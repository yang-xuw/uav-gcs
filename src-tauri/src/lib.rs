mod archive;
extern crate mavlink as mavlink_core;
mod bootloader;
mod cdc_firmware;
mod documents;
mod parameter_files;
mod protocol;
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
use tauri::{AppHandle, Emitter, Manager, State};

const SESSION_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const SESSION_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize)]
struct SerialPortInfo {
    name: String,
    port_type: String,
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
) -> Result<(), String> {
    let startup = session_mgr.start_connect_session(&session_id, app_handle)?;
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
) -> Result<(), String> {
    session_mgr.send_session_bytes(&session_id, bytes)
}

#[tauri::command]
fn start_session_repeat_send(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    bytes: Vec<u8>,
    count: u64,
    interval_ms: u64,
    run_id: u64,
) -> Result<(), String> {
    session_mgr.start_session_repeat_send(&session_id, bytes, count, interval_ms, run_id)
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

// --- Bootloader state and commands ---

struct DetectionTask {
    cancel_flag: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

pub struct BootloaderState {
    lifecycle_lock: Mutex<()>,
    detection_task: Mutex<Option<DetectionTask>>,
    detected_connection: bootloader::SharedBootloaderConnection,
    flash_cancel_flag: Arc<AtomicBool>,
    flash_running: Arc<AtomicBool>,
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
            flash_cancel_flag: Arc::new(AtomicBool::new(false)),
            flash_running: Arc::new(AtomicBool::new(false)),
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
    if bootloader_state.flash_running.load(Ordering::SeqCst) {
        return Err("Cannot scan for a bootloader while firmware flashing is active".into());
    }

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
fn flash_bootloader_firmware(
    app_handle: AppHandle,
    port_name: Option<String>,
    file_path: String,
    bootloader_state: State<'_, BootloaderState>,
    cdc_state: State<'_, cdc_firmware::CdcFirmwareState>,
) -> Result<(), String> {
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
    bootloader_state
        .flash_running
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "Firmware flashing is already active".to_string())?;

    if let Err(error) = bootloader_state.stop_detection(false) {
        bootloader_state
            .flash_running
            .store(false, Ordering::SeqCst);
        return Err(error);
    }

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

    bootloader_state
        .flash_cancel_flag
        .store(false, Ordering::SeqCst);
    let cancel = bootloader_state.flash_cancel_flag.clone();
    let flash_running = bootloader_state.flash_running.clone();
    let handle = app_handle.clone();

    std::thread::spawn(move || {
        let result = bootloader::flash_firmware(
            port_name.as_deref(),
            &path,
            &handle,
            &cancel,
            Default::default(),
            retained_connection,
        );

        flash_running.store(false, Ordering::SeqCst);
        match result {
            Ok(outcome) => {
                let message = format!(
                    "Flash complete. {} bytes written, rebooting.",
                    outcome.bytes_written
                );
                bootloader::emit_log(&handle, "info", "done", &message);
                let _ = handle.emit(
                    "flash-progress",
                    bootloader::FlashProgress {
                        stage: "done".into(),
                        percent: 100.0,
                        message,
                    },
                );
            }
            Err(e) => {
                let level = if matches!(&e, BootloaderError::Cancelled) {
                    "warn"
                } else {
                    "error"
                };
                let msg = match &e {
                    BootloaderError::Io(io_err) => format!("Serial I/O error: {}", io_err),
                    BootloaderError::Protocol(p) => p.clone(),
                    BootloaderError::CrcMismatch { local, board } => {
                        format!("CRC mismatch: local=0x{:08X}, board=0x{:08X}", local, board)
                    }
                    BootloaderError::Cancelled => "Flash cancelled by user".into(),
                };
                bootloader::emit_log(&handle, level, "error", &msg);
                let _ = handle.emit(
                    "flash-progress",
                    bootloader::FlashProgress {
                        stage: "error".into(),
                        percent: 0.0,
                        message: msg,
                    },
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
fn cancel_bootloader_flash(state: State<'_, BootloaderState>) -> Result<(), String> {
    state.flash_cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BootloaderState::new())
        .manage(cdc_firmware::CdcFirmwareState::default())
        .manage(SessionManager::new())
        .manage(archive::ArchiveWrites::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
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
            acknowledge_session_events,
            session_delivery_stats,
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
            documents::ensure_session_archive_directory,
            archive::begin_session_archive_write,
            archive::append_session_archive_write,
            archive::finish_session_archive_write,
            archive::abort_session_archive_write,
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
            flash_bootloader_firmware,
            cancel_bootloader_flash,
            cdc_firmware::runtime::inspect_cdc_firmware_package,
            cdc_firmware::runtime::cdc_firmware_status,
            cdc_firmware::runtime::start_cdc_firmware_task,
            cdc_firmware::runtime::cancel_cdc_firmware_task,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
