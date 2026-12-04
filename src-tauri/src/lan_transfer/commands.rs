use super::chat::History;
use super::instance::Instance;
use super::manifest::{self, SourceInfo};
use super::transfer::{Direction, Phase};
use super::{random_id, valid_device_name, valid_id, Folders, Status, TransferService};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager, State, WebviewWindow};

const CHANGED_EVENT: &str = "lan-transfer-changed";

pub(crate) fn install(app: &tauri::App) -> Result<(), String> {
    let host = sysinfo::System::host_name()
        .filter(|name| valid_device_name(name))
        .unwrap_or_else(|| "UAV GCS".into());
    let config = app.path().app_config_dir().ok();
    let instance = match &config {
        Some(root) => Instance::claim(root),
        None => Some(Instance::first()),
    };
    let service = match &instance {
        Some(instance) => {
            let id = config
                .as_ref()
                .map(|root| load_identity(&root.join(instance.file_name("lan-transfer-id"))))
                .unwrap_or_else(random_id)?;
            let preference = config
                .as_ref()
                .map(|root| root.join(instance.file_name("lan-transfer-reception")));
            let folders = match crate::documents::lan_dir(app.handle()) {
                Ok(root) => {
                    let records = instance.records_dir(&root);
                    Some(Folders::new(root, records))
                }
                Err(error) => {
                    log::warn!("LAN conversation records are unavailable: {error}");
                    None
                }
            };
            if instance.number() > 1 {
                log::info!(
                    "LAN Transfer runs as instance {} on this computer",
                    instance.number()
                );
            }
            TransferService::new(id, instance.device_name(&host), preference, folders)
        }
        None => {
            log::warn!("Every LAN Transfer instance slot is in use; this process uses a temporary identity");
            TransferService::new(random_id()?, format!("{host} (temporary)"), None, None)
        }
    };
    if let Some(instance) = instance {
        app.manage(InstanceLock(instance));
    }
    app.manage(service.clone());
    tauri::async_runtime::spawn(service.clone().run());
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = service.closed.cancelled() => break,
                _ = service.notify.notified() => {},
            }
            let _ = handle.emit_to("main", CHANGED_EVENT, ());
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
    });
    Ok(())
}

/// Keeps this process's instance slot locked until the app exits.
struct InstanceLock(#[allow(dead_code)] Instance);

/// Reads this computer's conversation identity, creating it on first use. A new identity is
/// still usable for this run when it cannot be saved; peers then see a new contact next time.
fn load_identity(path: &Path) -> Result<String, String> {
    if let Ok(value) = std::fs::read_to_string(path) {
        let value = value.trim();
        if valid_id(value) {
            return Ok(value.to_owned());
        }
    }
    let id = random_id()?;
    let saved = path
        .parent()
        .ok_or_else(|| "Missing settings folder.".to_owned())
        .and_then(|parent| std::fs::create_dir_all(parent).map_err(|error| error.to_string()))
        .and_then(|()| std::fs::write(path, format!("{id}\n")).map_err(|error| error.to_string()));
    if let Err(error) = saved {
        log::warn!("Could not save the LAN transfer identity: {error}");
    }
    Ok(id)
}

fn main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("LAN transfer is available from the main window.".into())
    }
}

#[tauri::command]
pub(crate) fn lan_transfer_play_notification(window: WebviewWindow) -> Result<(), String> {
    main_window(&window)?;

    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Diagnostics::Debug::MessageBeep;
        use windows_sys::Win32::UI::WindowsAndMessaging::MB_ICONINFORMATION;
        // The Win32 function queues the user's configured system sound.
        if unsafe { MessageBeep(MB_ICONINFORMATION) } == 0 {
            return Err("Windows could not play the transfer sound.".into());
        }
    }

    #[cfg(target_os = "macos")]
    {
        #[link(name = "AppKit", kind = "framework")]
        extern "C" {
            fn NSBeep();
        }
        window
            .run_on_main_thread(|| unsafe { NSBeep() })
            .map_err(|error| error.to_string())?;
    }

    #[cfg(any(
        target_os = "linux",
        target_os = "dragonfly",
        target_os = "freebsd",
        target_os = "netbsd",
        target_os = "openbsd"
    ))]
    {
        use gtk::prelude::WidgetExt;
        let webview = window.clone();
        window
            .run_on_main_thread(move || {
                if let Ok(window) = webview.gtk_window() {
                    window.error_bell();
                }
            })
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn lan_transfer_status(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
) -> Result<Status, String> {
    main_window(&window)?;
    Ok(state.status())
}

#[tauri::command]
pub(crate) async fn lan_transfer_set_receiving(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    enabled: bool,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().set_receiving(enabled).await
}

#[tauri::command]
pub(crate) async fn lan_transfer_cancel(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    id: String,
    direction: Direction,
) -> Result<(), String> {
    main_window(&window)?;
    let changed = match direction {
        Direction::Incoming => state.incoming(&id).is_some_and(|job| {
            let phase = if job.decision().phase == Phase::Pending {
                Phase::Rejected
            } else {
                Phase::Cancelled
            };
            job.cancel(phase)
        }),
        Direction::Outgoing => state.outgoing(&id).is_some_and(|job| {
            if job.cancel() {
                tokio::spawn(async move {
                    job.notify_receiver().await;
                });
                true
            } else {
                false
            }
        }),
    };
    if changed {
        state.changed();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn lan_transfer_retry(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    id: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().retry(&id).await
}

#[tauri::command]
pub(crate) async fn lan_transfer_describe_paths(
    window: WebviewWindow,
    paths: Vec<PathBuf>,
) -> Result<Vec<SourceInfo>, String> {
    main_window(&window)?;
    tokio::task::spawn_blocking(move || manifest::describe(paths))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn lan_transfer_share(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    address: Ipv4Addr,
    paths: Vec<PathBuf>,
    revision: u64,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().share(address, paths, revision).await
}

#[tauri::command]
pub(crate) async fn lan_transfer_stop_share(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    revision: u64,
    cancel_downloads: bool,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().stop_share(revision, cancel_downloads).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn lan_chat_history(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
) -> Result<History, String> {
    main_window(&window)?;
    state.history(&contact).await
}

#[tauri::command]
pub(crate) async fn lan_chat_send_message(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    text: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().send_message(&contact, text).await
}

#[tauri::command]
pub(crate) async fn lan_chat_retry_message(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    id: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().retry_message(&contact, &id).await
}

#[tauri::command]
pub(crate) async fn lan_chat_send_files(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    paths: Vec<PathBuf>,
) -> Result<(), String> {
    main_window(&window)?;
    state.inner().send_files(&contact, paths).await
}

#[tauri::command]
pub(crate) async fn lan_chat_accept_transfer(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    id: String,
    destination: Option<PathBuf>,
) -> Result<(), String> {
    main_window(&window)?;
    state
        .inner()
        .accept_transfer(&contact, &id, destination)
        .await
}

#[tauri::command]
pub(crate) fn lan_chat_set_alias(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    alias: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.set_alias(&contact, &alias)
}

#[tauri::command]
pub(crate) fn lan_chat_set_auto_receive(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    enabled: bool,
) -> Result<(), String> {
    main_window(&window)?;
    state.set_auto_receive(&contact, enabled)
}

#[tauri::command]
pub(crate) fn lan_chat_mark_read(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.mark_read(&contact);
    Ok(())
}

#[tauri::command]
pub(crate) async fn lan_chat_add_address(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    address: SocketAddrV4,
) -> Result<String, String> {
    main_window(&window)?;
    state.inner().add_address(address).await
}

#[tauri::command]
pub(crate) async fn lan_chat_open_transfer(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: String,
    id: String,
) -> Result<(), String> {
    main_window(&window)?;
    state.open_transfer(&contact, &id).await
}

#[tauri::command]
pub(crate) async fn lan_chat_open_folder(
    window: WebviewWindow,
    state: State<'_, Arc<TransferService>>,
    contact: Option<String>,
) -> Result<(), String> {
    main_window(&window)?;
    state.open_folder(contact.as_deref()).await
}
