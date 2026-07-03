mod bootloader;
mod protocol;
mod session;
mod transport;

use bootloader::BootloaderError;
use serde::Serialize;
use serialport::{SerialPortInfo as SerialPortInfoRaw, SerialPortType};
use session::manager::SessionManager;
use session::types::{ProtocolCommandRequest, SessionConfig};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_SESSION_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const DOCUMENTS_APP_DIR_NAME: &str = "uav-gcs";
const SESSION_ARCHIVE_DIR_NAME: &str = "session";
const HLOG_DIR_NAME: &str = "hlog";
const ULG_DIR_NAME: &str = "ulg";

#[derive(Debug, Clone, Serialize)]
struct SerialPortInfo {
    name: String,
    port_type: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveSessionArchiveResult {
    path: String,
    bytes_written: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadSessionArchiveResult {
    path: String,
    archive_json: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionArchiveDirectoryResult {
    path: String,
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
fn connect_session(
    session_mgr: State<'_, SessionManager>,
    app_handle: AppHandle,
    session_id: String,
) -> Result<(), String> {
    session_mgr.connect_session(&session_id, app_handle)
}

#[tauri::command]
fn disconnect_session(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
) -> Result<(), String> {
    session_mgr.disconnect_session(&session_id)
}

#[tauri::command]
fn send_session_text(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    text: String,
) -> Result<(), String> {
    session_mgr.send_session_text(&session_id, &text)
}

#[tauri::command]
fn send_session_hex(
    session_mgr: State<'_, SessionManager>,
    session_id: String,
    hex: String,
) -> Result<(), String> {
    session_mgr.send_session_hex(&session_id, &hex)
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
fn send_session_protocol_command(
    session_mgr: State<'_, SessionManager>,
    request: ProtocolCommandRequest,
) -> Result<(), String> {
    session_mgr.send_session_protocol_command(request)
}

#[tauri::command]
fn ensure_session_archive_directory(
    app_handle: AppHandle,
) -> Result<SessionArchiveDirectoryResult, String> {
    let app_dir = ensure_app_document_directories(&app_handle)?;
    Ok(SessionArchiveDirectoryResult {
        path: app_dir
            .join(SESSION_ARCHIVE_DIR_NAME)
            .to_string_lossy()
            .to_string(),
    })
}

fn ensure_app_document_directories(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let documents = app_handle
        .path()
        .document_dir()
        .map_err(|e| format!("Failed to resolve documents directory: {}", e))?;
    let app_dir = documents.join(DOCUMENTS_APP_DIR_NAME);

    for directory in [SESSION_ARCHIVE_DIR_NAME, HLOG_DIR_NAME, ULG_DIR_NAME] {
        let path = app_dir.join(directory);
        std::fs::create_dir_all(&path)
            .map_err(|e| format!("Failed to create directory {}: {}", path.display(), e))?;
    }

    Ok(app_dir)
}

#[tauri::command]
fn save_session_archive(
    path: String,
    archive_json: String,
) -> Result<SaveSessionArchiveResult, String> {
    if path.trim().is_empty() {
        return Err("Archive path is empty".into());
    }
    if archive_json.trim().is_empty() {
        return Err("Archive payload is empty".into());
    }

    serde_json::from_str::<serde_json::Value>(&archive_json)
        .map_err(|e| format!("Archive payload is not valid JSON: {}", e))?;

    let path_buf = PathBuf::from(&path);
    if let Some(parent) = path_buf.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(format!(
                "Archive directory does not exist: {}",
                parent.display()
            ));
        }
    }

    let mut file = std::fs::File::create(&path_buf)
        .map_err(|e| format!("Failed to create archive {}: {}", path_buf.display(), e))?;
    file.write_all(archive_json.as_bytes())
        .map_err(|e| format!("Failed to write archive {}: {}", path_buf.display(), e))?;
    file.write_all(b"\n")
        .map_err(|e| format!("Failed to finalize archive {}: {}", path_buf.display(), e))?;
    file.flush()
        .map_err(|e| format!("Failed to flush archive {}: {}", path_buf.display(), e))?;

    Ok(SaveSessionArchiveResult {
        path,
        bytes_written: (archive_json.len() + 1) as u64,
    })
}

#[tauri::command]
fn load_session_archive(path: String) -> Result<LoadSessionArchiveResult, String> {
    if path.trim().is_empty() {
        return Err("Archive path is empty".into());
    }

    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(format!("Archive file not found: {}", path_buf.display()));
    }
    if !path_buf.is_file() {
        return Err(format!(
            "Archive path is not a file: {}",
            path_buf.display()
        ));
    }
    let metadata = std::fs::metadata(&path_buf)
        .map_err(|e| format!("Failed to inspect archive {}: {}", path_buf.display(), e))?;
    if metadata.len() > MAX_SESSION_ARCHIVE_BYTES {
        return Err(format!(
            "Archive file is too large: {} bytes (limit {} bytes)",
            metadata.len(),
            MAX_SESSION_ARCHIVE_BYTES
        ));
    }

    let archive_json = std::fs::read_to_string(&path_buf)
        .map_err(|e| format!("Failed to read archive {}: {}", path_buf.display(), e))?;
    serde_json::from_str::<serde_json::Value>(&archive_json)
        .map_err(|e| format!("Archive file is not valid JSON: {}", e))?;

    Ok(LoadSessionArchiveResult { path, archive_json })
}

// --- Bootloader state and commands ---

pub struct BootloaderState {
    cancel_flag: Arc<AtomicBool>,
}

impl Default for BootloaderState {
    fn default() -> Self {
        Self::new()
    }
}

impl BootloaderState {
    pub fn new() -> Self {
        Self {
            cancel_flag: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[tauri::command]
fn start_bootloader_detection(
    app_handle: AppHandle,
    bootloader_state: State<'_, BootloaderState>,
) -> Result<(), String> {
    bootloader_state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel = bootloader_state.cancel_flag.clone();
    bootloader::run_detection_loop(app_handle, cancel, None);
    Ok(())
}

#[tauri::command]
fn stop_bootloader_detection(state: State<'_, BootloaderState>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn flash_bootloader_firmware(
    app_handle: AppHandle,
    port_name: String,
    file_path: String,
    bootloader_state: State<'_, BootloaderState>,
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

    bootloader_state.cancel_flag.store(false, Ordering::SeqCst);
    let cancel = bootloader_state.cancel_flag.clone();
    let handle = app_handle.clone();

    std::thread::spawn(move || {
        let result =
            bootloader::flash_firmware(&port_name, &path, &handle, &cancel, Default::default());

        if let Err(e) = result {
            let msg = match &e {
                BootloaderError::Io(io_err) => format!("Serial I/O error: {}", io_err),
                BootloaderError::Protocol(p) => p.clone(),
                BootloaderError::CrcMismatch { local, board } => {
                    format!("CRC mismatch: local=0x{:08X}, board=0x{:08X}", local, board)
                }
                BootloaderError::Cancelled => "Flash cancelled by user".into(),
            };
            let _ = handle.emit(
                "flash-progress",
                bootloader::FlashProgress {
                    stage: "error".into(),
                    percent: 0.0,
                    message: msg,
                },
            );
        }
    });

    Ok(())
}

#[tauri::command]
fn cancel_bootloader_flash(state: State<'_, BootloaderState>) -> Result<(), String> {
    state.cancel_flag.store(true, Ordering::SeqCst);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(BootloaderState::new())
        .manage(SessionManager::new())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Err(error) = ensure_app_document_directories(app.handle()) {
                log::warn!("Failed to initialize document directories: {}", error);
            }
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_serial_ports,
            // Generic session commands
            list_parsers,
            create_session,
            update_session,
            remove_session,
            connect_session,
            disconnect_session,
            send_session_text,
            send_session_hex,
            send_session_bytes,
            start_session_repeat_send,
            stop_session_repeat_send,
            send_session_protocol_command,
            ensure_session_archive_directory,
            save_session_archive,
            load_session_archive,
            // Bootloader
            start_bootloader_detection,
            stop_bootloader_detection,
            flash_bootloader_firmware,
            cancel_bootloader_flash,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
