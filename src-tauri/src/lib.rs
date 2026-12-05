mod archive;
mod automation;
extern crate mavlink as mavlink_core;
mod bootloader;
mod cdc_firmware;
mod documents;
mod lan_transfer;
mod parameter_files;
mod protocol;
mod serial_probe;
mod session;
mod transport;

use bootloader::BootloaderError;
use serde::Serialize;
use serialport::{SerialPortInfo as SerialPortInfoRaw, SerialPortType};
use session::delivery::{DeliveryStats, EventAcknowledgement};
use session::manager::SessionManager;
use session::types::{
    ProtocolCommandRequest, SessionConfig, SessionMessageQueryRequest, SessionMessageQueryResponse,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

const SESSION_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const SESSION_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize)]
struct SerialPortInfo {
    name: String,
    port_type: String,
    usb: bool,
}

#[tauri::command]
fn subscribe_session_events(
    state: State<'_, SessionManager>,
    channel: tauri::ipc::Channel<tauri::ipc::InvokeResponseBody>,
) {
    state.subscribe_events(channel);
}

#[tauri::command]
fn acknowledge_session_events(
    state: State<'_, SessionManager>,
    acknowledgements: Vec<EventAcknowledgement>,
    frontend_cache_bytes: Option<usize>,
) {
    state.delivery.report_frontend_cache(frontend_cache_bytes);
    state.delivery.acknowledge(acknowledgements);
}

#[tauri::command]
fn session_delivery_stats(
    state: State<'_, SessionManager>,
    frontend_cache_bytes: Option<usize>,
) -> Result<DeliveryStats, String> {
    state.delivery.stats(frontend_cache_bytes)
}

#[tauri::command]
fn list_serial_ports() -> Vec<SerialPortInfo> {
    match serialport::available_ports() {
        Ok(ports) => ports
            .into_iter()
            .filter(|p| {
                matches!(
                    p.port_type,
                    SerialPortType::UsbPort(_) | SerialPortType::BluetoothPort
                )
            })
            .map(|p| SerialPortInfo {
                name: p.port_name.clone(),
                port_type: serial_port_label(&p),
                usb: matches!(p.port_type, SerialPortType::UsbPort(_)),
            })
            .collect(),
        Err(e) => {
            log::warn!("Failed to enumerate serial ports: {}", e);
            vec![]
        }
    }
}

fn serial_port_label(port: &SerialPortInfoRaw) -> String {
    match &port.port_type {
        SerialPortType::UsbPort(info) => {
            let device = info
                .product
                .as_deref()
                .or(info.manufacturer.as_deref())
                .unwrap_or("USB Serial");

            let mut parts = vec![
                device.to_string(),
                format!("VID {:04X} / PID {:04X}", info.vid, info.pid),
            ];
            if let Some(serial_number) = &info.serial_number {
                if !serial_number.is_empty() {
                    parts.push(format!("SN {}", serial_number));
                }
            }
            parts.join(" - ")
        }
        SerialPortType::BluetoothPort => "Bluetooth Serial".to_string(),
        SerialPortType::PciPort => "PCI Serial".to_string(),
        SerialPortType::Unknown => "Serial Port".to_string(),
    }
}

// --- Generic session commands ---

#[tauri::command]
fn list_parsers(session_mgr: State<'_, SessionManager>) -> Vec<session::types::ParserDescriptor> {
    session_mgr.list_parsers()
}

#[tauri::command]
fn create_session(
    session_mgr: State<'_, SessionManager>,
    config: SessionConfig,
) -> Result<(), String> {
    session_mgr.create_session(config)
}

#[tauri::command]
fn update_session(
    session_mgr: State<'_, SessionManager>,
    config: SessionConfig,
) -> Result<(), String> {
    session_mgr.update_session(config)
}

#[tauri::command]
fn remove_session(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
) -> Result<(), String> {
    session_mgr.remove_session(&session_id)
}

#[tauri::command]
async fn connect_session(
    session_mgr: State<'_, SessionManager>,
    app_handle: AppHandle,
    session_id: String,
    document_path: Option<String>,
) -> Result<(), String> {
    let startup = session_mgr.start_connect_session(&session_id, app_handle, document_path)?;
    match tokio::time::timeout(SESSION_STARTUP_TIMEOUT, startup).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(format!(
            "Session {} worker stopped before reporting startup",
            session_id
        )),
        Err(_) => {
            if let Ok(stopped) = session_mgr.start_disconnect_session(&session_id) {
                let _ = tokio::time::timeout(SESSION_SHUTDOWN_TIMEOUT, stopped).await;
            }
            Err(format!(
                "Session {} startup timed out after {} seconds",
                session_id,
                SESSION_STARTUP_TIMEOUT.as_secs()
            ))
        }
    }
}

#[tauri::command]
async fn disconnect_session(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
) -> Result<(), String> {
    let stopped = session_mgr.start_disconnect_session(&session_id)?;
    match tokio::time::timeout(SESSION_SHUTDOWN_TIMEOUT, stopped).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err(format!(
            "Session {} worker stopped without acknowledging disconnect",
            session_id
        )),
        Err(_) => Err(format!(
            "Session {} disconnect timed out after {} seconds",
            session_id,
            SESSION_SHUTDOWN_TIMEOUT.as_secs()
        )),
    }
}

#[tauri::command]
fn send_session_bytes(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    bytes: Vec<u8>,
    generation: Option<u64>,
) -> Result<(), String> {
    session_mgr.send_session_bytes(&session_id, bytes, generation)
}

#[tauri::command]
fn start_session_repeat_send(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    bytes: Vec<u8>,
    count: u64,
    interval_ms: u64,
    run_id: u64,
    generation: Option<u64>,
) -> Result<(), String> {
    session_mgr.start_session_repeat_send(
        &session_id,
        bytes,
        count,
        interval_ms,
        run_id,
        generation,
    )
}

#[tauri::command]
fn stop_session_repeat_send(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    run_id: u64,
) -> Result<(), String> {
    session_mgr.stop_session_repeat_send(&session_id, run_id)
}

#[tauri::command]
async fn send_session_protocol_command(
    session_mgr: State<'_, SessionManager>,
    request: ProtocolCommandRequest,
) -> Result<(), String> {
    let reply = session_mgr.start_session_protocol_command(request)?;
    match tokio::time::timeout(Duration::from_secs(2), reply).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("Session worker stopped before handling command".into()),
        Err(_) => Err("Protocol command timed out in worker".into()),
    }
}

#[tauri::command]
async fn query_session_message(
    session_mgr: State<'_, SessionManager>,
    request: SessionMessageQueryRequest,
) -> Result<SessionMessageQueryResponse, String> {
    let response = session_mgr.start_session_message_query(request)?;
    match tokio::time::timeout(Duration::from_secs(5), response).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("Source log closed before the message could be read".into()),
        Err(_) => Err("Message query timed out".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MessageExportRecord {
    message: session::types::DecodedMessage,
    // A decimal string preserves the log's u64 clock across the JS boundary.
    timestamp_us: String,
    record_index: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MessageExportPage {
    records: Vec<MessageExportRecord>,
    record_count: u64,
}

#[tauri::command]
async fn query_message_export_page(
    session_mgr: State<'_, SessionManager>,
    mut request: SessionMessageQueryRequest,
) -> Result<MessageExportPage, String> {
    let mut index = request
        .record_index
        .ok_or("Export requires a record index")?;
    let mut records = Vec::new();
    let mut bytes = 0;
    loop {
        let response = query_session_message(session_mgr.clone(), request.clone()).await?;
        let record_count = response.record_count;
        let record = MessageExportRecord {
            message: response.message,
            record_index: response.record_index,
            timestamp_us: response.timestamp_us.to_string(),
        };
        bytes += serde_json::to_vec(&record)
            .map_err(|e| e.to_string())?
            .len();
        records.push(record);
        index += 1;
        if index >= record_count || records.len() >= 128 || bytes >= 256 * 1024 {
            return Ok(MessageExportPage {
                records,
                record_count,
            });
        }
        request.record_index = Some(index);
    }
}

// --- Bootloader state and commands ---

struct DetectionTask {
    cancel_flag: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

pub struct BootloaderState {
    lifecycle_lock: Mutex<()>,
    detection_task: Mutex<Option<DetectionTask>>,
    detected_connection: bootloader::SharedBootloaderConnection,
    flash: Arc<bootloader::FlashState>,
}

impl Default for BootloaderState {
    fn default() -> Self {
        Self::new()
    }
}

impl BootloaderState {
    pub fn new() -> Self {
        Self {
            lifecycle_lock: Mutex::new(()),
            detection_task: Mutex::new(None),
            detected_connection: Arc::new(Mutex::new(None)),
            flash: Arc::new(bootloader::FlashState::default()),
        }
    }

    fn stop_detection(&self, release_connection: bool) -> Result<(), String> {
        let task = self
            .detection_task
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();

        if let Some(task) = task {
            task.cancel_flag.store(true, Ordering::SeqCst);
            task.handle
                .join()
                .map_err(|_| "Bootloader detection thread panicked".to_string())?;
        }

        if release_connection {
            self.detected_connection
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
        }

        Ok(())
    }
}

#[tauri::command]
fn start_bootloader_detection(
    app_handle: AppHandle,
    bootloader_state: State<'_, BootloaderState>,
    cdc_state: State<'_, cdc_firmware::CdcFirmwareState>,
) -> Result<(), String> {
    let _lifecycle = bootloader_state
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cdc_state.is_running() {
        return Err("A CDC firmware task is already active".into());
    }
    if bootloader_state.flash.is_running() {
        return Err("Cannot scan for a bootloader while firmware flashing is active".into());
    }

    cdc_state.stop_detection(true);
    bootloader_state.stop_detection(true)?;
    let cancel = Arc::new(AtomicBool::new(false));
    let handle = bootloader::run_detection_loop(
        app_handle,
        cancel.clone(),
        None,
        bootloader_state.detected_connection.clone(),
    );
    *bootloader_state
        .detection_task
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(DetectionTask {
        cancel_flag: cancel,
        handle,
    });
    Ok(())
}

#[tauri::command]
fn stop_bootloader_detection(state: State<'_, BootloaderState>) -> Result<(), String> {
    let _lifecycle = state
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.stop_detection(true)
}

#[tauri::command]
fn bootloader_flash_status(state: State<'_, BootloaderState>) -> Option<bootloader::FlashProgress> {
    state.flash.snapshot()
}

#[tauri::command]
fn flash_bootloader_firmware(
    app_handle: AppHandle,
    port_name: Option<String>,
    file_path: String,
    expected_board_id: Option<u32>,
    task_id: Option<String>,
    bootloader_state: State<'_, BootloaderState>,
    cdc_state: State<'_, cdc_firmware::CdcFirmwareState>,
) -> Result<(), String> {
    let exact_port = task_id.is_some();
    if exact_port
        && (port_name
            .as_deref()
            .map_or(true, |port| port.trim().is_empty())
            || expected_board_id.is_none())
    {
        return Err(
            "Provide an explicit serial port and PX4 board ID for the firmware task".into(),
        );
    }
    let path = PathBuf::from(&file_path);
    if !path.exists() {
        return Err(format!("Firmware file not found: {}", file_path));
    }
    if !path.is_file() {
        return Err(format!("Not a file: {}", file_path));
    }
    let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if metadata.len() == 0 {
        return Err("Firmware file is empty".into());
    }

    let _lifecycle = bootloader_state
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if cdc_state.is_running() {
        return Err("A CDC firmware task is already active".into());
    }
    if bootloader_state.flash.is_running() {
        return Err("Firmware flashing is already active".into());
    }
    cdc_state.stop_detection(true);
    bootloader_state.stop_detection(false)?;

    let retained_connection = bootloader::take_retained_connection(
        &bootloader_state.detected_connection,
        port_name.as_deref(),
    );
    if retained_connection.is_none() {
        bootloader_state
            .detected_connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
    }

    bootloader_state.flash.begin(&app_handle, task_id);
    let flash = bootloader_state.flash.clone();
    let handle = app_handle.clone();

    let spawned = std::thread::Builder::new()
        .name("px4-firmware".into())
        .spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                bootloader::flash_firmware(
                    port_name.as_deref(),
                    &path,
                    &handle,
                    &flash,
                    bootloader::FlashFlags {
                        expected_board_id,
                        exact_port,
                    },
                    retained_connection,
                )
            }));
            match result {
                Ok(Ok(outcome)) => {
                    let message = format!(
                        "Flash complete: {} bytes written and verified. The board is rebooting.",
                        outcome.bytes_written
                    );
                    flash.finish(&handle, "done", "info", &message);
                }
                Ok(Err(BootloaderError::Cancelled)) => {
                    flash.finish(&handle, "cancelled", "warn", "Firmware flash cancelled.")
                }
                Ok(Err(error)) => flash.finish(&handle, "error", "error", &error.to_string()),
                Err(_) => flash.finish(
                    &handle,
                    "error",
                    "error",
                    "PX4 firmware worker stopped unexpectedly.",
                ),
            }
        });
    if let Err(error) = spawned {
        let message = format!("Could not start PX4 firmware worker: {error}");
        bootloader_state
            .flash
            .finish(&app_handle, "error", "error", &message);
        return Err(message);
    }

    Ok(())
}

#[tauri::command]
fn cancel_bootloader_flash(state: State<'_, BootloaderState>, task_id: Option<String>) {
    state.flash.cancel(task_id.as_deref());
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BootloaderState::new())
        .manage(cdc_firmware::CdcFirmwareState::default())
        .manage(SessionManager::new())
        .manage(archive::DocumentWrites::default())
        .manage(automation::Automation::default())
        .on_window_event(|window, event| {
            if window.label() == automation::MAIN_WINDOW
                && matches!(event, tauri::WindowEvent::Destroyed)
            {
                window.state::<automation::Automation>().stop();
                if let Some(transfers) = window.try_state::<Arc<lan_transfer::TransferService>>() {
                    transfers.shutdown();
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Err(error) = lan_transfer::commands::install(app) {
                log::warn!("Could not initialize LAN transfer: {error}");
            }
            match app.path().app_cache_dir() {
                Ok(root) => {
                    protocol::mavlink::configure_parameter_cache(root.join("hammer-parameters"))
                }
                Err(error) => log::warn!("Parameter metadata disk cache is unavailable: {error}"),
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            let app_handle = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = documents::ensure_app_document_directories(&app_handle) {
                    log::warn!("Failed to initialize document directories: {}", error);
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_serial_ports,
            subscribe_session_events,
            acknowledge_session_events,
            session_delivery_stats,
            automation::mcp_register_tools,
            automation::mcp_start,
            automation::mcp_status,
            automation::mcp_stop,
            automation::mcp_grant_client,
            automation::mcp_revoke_client,
            automation::mcp_update_client,
            automation::mcp_review_permission_request,
            automation::mcp_decide_permission_request,
            automation::mcp_validate_path,
            automation::mcp_finish_call,
            lan_transfer::commands::lan_transfer_status,
            lan_transfer::commands::lan_transfer_play_notification,
            lan_transfer::commands::lan_transfer_set_receiving,
            lan_transfer::commands::lan_transfer_cancel,
            lan_transfer::commands::lan_transfer_retry,
            lan_transfer::commands::lan_transfer_describe_paths,
            lan_transfer::commands::lan_transfer_share,
            lan_transfer::commands::lan_transfer_stop_share,
            lan_transfer::commands::lan_chat_history,
            lan_transfer::commands::lan_chat_send_message,
            lan_transfer::commands::lan_chat_retry_message,
            lan_transfer::commands::lan_chat_send_files,
            lan_transfer::commands::lan_chat_accept_transfer,
            lan_transfer::commands::lan_chat_set_alias,
            lan_transfer::commands::lan_chat_set_auto_receive,
            lan_transfer::commands::lan_chat_mark_read,
            lan_transfer::commands::lan_chat_add_address,
            lan_transfer::commands::lan_chat_open_transfer,
            lan_transfer::commands::lan_chat_open_folder,
            // Generic session commands
            list_parsers,
            create_session,
            update_session,
            remove_session,
            connect_session,
            disconnect_session,
            send_session_bytes,
            start_session_repeat_send,
            stop_session_repeat_send,
            send_session_protocol_command,
            query_session_message,
            query_message_export_page,
            archive::begin_message_export,
            documents::ensure_session_archive_directory,
            archive::begin_session_archive_write,
            archive::append_document_write,
            archive::finish_document_write,
            archive::abort_document_write,
            documents::load_session_archive,
            documents::inspect_document_path,
            documents::reveal_document_location,
            documents::list_session_recoveries,
            documents::delete_session_recovery,
            documents::clear_session_recoveries,
            documents::save_diagnostics_log,
            parameter_files::read_parameter_profile,
            parameter_files::write_parameter_profile,
            documents::get_app_runtime_info,
            // Bootloader
            start_bootloader_detection,
            stop_bootloader_detection,
            bootloader_flash_status,
            flash_bootloader_firmware,
            cancel_bootloader_flash,
            cdc_firmware::runtime::inspect_cdc_firmware_package,
            cdc_firmware::runtime::cdc_firmware_status,
            cdc_firmware::runtime::start_cdc_firmware_task,
            cdc_firmware::runtime::cancel_cdc_firmware_task,
            cdc_firmware::runtime::start_cdc_detection,
            cdc_firmware::runtime::stop_cdc_detection,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
