mod bootloader;
mod protocol;
mod session;
mod transport;

use bootloader::BootloaderError;
use serde::Serialize;
use serialport::{SerialPortInfo as SerialPortInfoRaw, SerialPortType};
use session::manager::SessionManager;
use session::types::{
    ProtocolCommandRequest, SessionConfig, SessionPlotQueryRequest, SessionPlotQueryResponse,
};
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_SESSION_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const DOCUMENTS_APP_DIR_NAME: &str = "uav-gcs";
const SESSION_ARCHIVE_DIR_NAME: &str = "session";
const SESSION_RECOVERY_DIR_NAME: &str = "recovery";
const HLOG_DIR_NAME: &str = "hlog";
const ULG_DIR_NAME: &str = "ulg";
const MAX_DIAGNOSTICS_BYTES: usize = 32 * 1024 * 1024;
const SESSION_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const SESSION_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(5);
const SESSION_PLOT_QUERY_TIMEOUT: Duration = Duration::from_secs(15);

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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocumentPathInfo {
    exists: bool,
    is_file: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionRecoveryInfo {
    session_id: String,
    path: String,
    modified_at_ms: u64,
    size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppRuntimeInfo {
    package_version: String,
    platform: String,
    architecture: String,
    app_data_dir: String,
    documents_dir: String,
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
async fn query_session_plot_data(
    session_mgr: State<'_, SessionManager>,
    request: SessionPlotQueryRequest,
) -> Result<SessionPlotQueryResponse, String> {
    let session_id = request.session_id.clone();
    let response = session_mgr.start_session_plot_query(request)?;
    match tokio::time::timeout(SESSION_PLOT_QUERY_TIMEOUT, response).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(format!(
            "Session {} worker stopped before returning plot data",
            session_id
        )),
        Err(_) => Err(format!(
            "Session {} plot query timed out after {} seconds",
            session_id,
            SESSION_PLOT_QUERY_TIMEOUT.as_secs()
        )),
    }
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

fn ensure_recovery_directory(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let directory = ensure_app_document_directories(app_handle)?
        .join(SESSION_ARCHIVE_DIR_NAME)
        .join(SESSION_RECOVERY_DIR_NAME);
    std::fs::create_dir_all(&directory).map_err(|e| {
        format!(
            "Failed to create recovery directory {}: {}",
            directory.display(),
            e
        )
    })?;
    Ok(directory)
}

fn safe_session_file_id(session_id: &str) -> Result<String, String> {
    let sanitized: String = session_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
        .collect();
    if sanitized.is_empty() || sanitized != session_id {
        return Err("Session id contains unsupported path characters".into());
    }
    Ok(sanitized)
}

#[tauri::command]
async fn inspect_document_path(path: String) -> Result<DocumentPathInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(path);
        match std::fs::metadata(path) {
            Ok(metadata) => Ok(DocumentPathInfo {
                exists: true,
                is_file: metadata.is_file(),
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(DocumentPathInfo {
                exists: false,
                is_file: false,
            }),
            Err(error) => Err(format!("Failed to inspect document path: {}", error)),
        }
    })
    .await
    .map_err(|error| format!("Document inspection task failed: {}", error))?
}

#[tauri::command]
async fn save_session_recovery(
    app_handle: AppHandle,
    session_id: String,
    archive_json: String,
) -> Result<SaveSessionArchiveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if archive_json.is_empty() {
            return Err("Recovery payload is empty".into());
        }
        if archive_json.len() as u64 > MAX_SESSION_ARCHIVE_BYTES {
            return Err(format!(
                "Recovery payload is too large: {} bytes (limit {} bytes)",
                archive_json.len(),
                MAX_SESSION_ARCHIVE_BYTES
            ));
        }
        serde_json::from_str::<serde_json::Value>(&archive_json)
            .map_err(|error| format!("Recovery payload is not valid JSON: {}", error))?;

        let session_id = safe_session_file_id(&session_id)?;
        let directory = ensure_recovery_directory(&app_handle)?;
        let path = directory.join(format!("{}.ugs", session_id));
        let temporary_path = directory.join(format!("{}.ugs.tmp", session_id));
        let mut file = std::fs::File::create(&temporary_path).map_err(|error| {
            format!(
                "Failed to create recovery snapshot {}: {}",
                temporary_path.display(),
                error
            )
        })?;
        file.write_all(archive_json.as_bytes())
            .and_then(|_| file.write_all(b"\n"))
            .and_then(|_| file.flush())
            .map_err(|error| format!("Failed to write recovery snapshot: {}", error))?;

        if path.exists() {
            std::fs::remove_file(&path).map_err(|error| {
                format!(
                    "Failed to replace recovery snapshot {}: {}",
                    path.display(),
                    error
                )
            })?;
        }
        std::fs::rename(&temporary_path, &path).map_err(|error| {
            format!(
                "Failed to finalize recovery snapshot {}: {}",
                path.display(),
                error
            )
        })?;

        Ok(SaveSessionArchiveResult {
            path: path.to_string_lossy().to_string(),
            bytes_written: (archive_json.len() + 1) as u64,
        })
    })
    .await
    .map_err(|error| format!("Recovery save task failed: {}", error))?
}

#[tauri::command]
async fn list_session_recoveries(
    app_handle: AppHandle,
) -> Result<Vec<SessionRecoveryInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = ensure_recovery_directory(&app_handle)?;
        let mut recoveries = Vec::new();
        for entry in std::fs::read_dir(&directory)
            .map_err(|error| format!("Failed to list recovery snapshots: {}", error))?
        {
            let entry =
                entry.map_err(|error| format!("Failed to read recovery entry: {}", error))?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("ugs") {
                continue;
            }
            let Some(session_id) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            let metadata = entry
                .metadata()
                .map_err(|error| format!("Failed to inspect recovery snapshot: {}", error))?;
            let modified_at_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            recoveries.push(SessionRecoveryInfo {
                session_id: session_id.to_string(),
                path: path.to_string_lossy().to_string(),
                modified_at_ms,
                size_bytes: metadata.len(),
            });
        }
        recoveries.sort_by_key(|entry| std::cmp::Reverse(entry.modified_at_ms));
        Ok(recoveries)
    })
    .await
    .map_err(|error| format!("Recovery list task failed: {}", error))?
}

#[tauri::command]
async fn delete_session_recovery(app_handle: AppHandle, session_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session_id = safe_session_file_id(&session_id)?;
        let path = ensure_recovery_directory(&app_handle)?.join(format!("{}.ugs", session_id));
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!(
                "Failed to delete recovery snapshot {}: {}",
                path.display(),
                error
            )),
        }
    })
    .await
    .map_err(|error| format!("Recovery delete task failed: {}", error))?
}

#[tauri::command]
async fn clear_session_recoveries(app_handle: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = ensure_recovery_directory(&app_handle)?;
        for entry in std::fs::read_dir(&directory)
            .map_err(|error| format!("Failed to list recovery snapshots: {}", error))?
        {
            let path = entry
                .map_err(|error| format!("Failed to read recovery entry: {}", error))?
                .path();
            if matches!(
                path.extension().and_then(|value| value.to_str()),
                Some("ugs" | "tmp")
            ) {
                std::fs::remove_file(&path).map_err(|error| {
                    format!(
                        "Failed to remove recovery snapshot {}: {}",
                        path.display(),
                        error
                    )
                })?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Recovery cleanup task failed: {}", error))?
}

#[tauri::command]
async fn save_diagnostics_log(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.trim().is_empty() {
            return Err("Diagnostics path is empty".into());
        }
        if content.len() > MAX_DIAGNOSTICS_BYTES {
            return Err(format!(
                "Diagnostics export exceeds {} bytes",
                MAX_DIAGNOSTICS_BYTES
            ));
        }
        std::fs::write(&path, content)
            .map_err(|error| format!("Failed to export diagnostics to {}: {}", path, error))
    })
    .await
    .map_err(|error| format!("Diagnostics export task failed: {}", error))?
}

#[tauri::command]
fn get_app_runtime_info(app_handle: AppHandle) -> Result<AppRuntimeInfo, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve application data directory: {}", error))?;
    let documents_dir = app_handle
        .path()
        .document_dir()
        .map_err(|error| format!("Failed to resolve documents directory: {}", error))?
        .join(DOCUMENTS_APP_DIR_NAME);
    Ok(AppRuntimeInfo {
        package_version: app_handle.package_info().version.to_string(),
        platform: std::env::consts::OS.to_string(),
        architecture: std::env::consts::ARCH.to_string(),
        app_data_dir: app_data_dir.to_string_lossy().to_string(),
        documents_dir: documents_dir.to_string_lossy().to_string(),
    })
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
) -> Result<(), String> {
    let _lifecycle = bootloader_state
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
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
            query_session_plot_data,
            ensure_session_archive_directory,
            save_session_archive,
            load_session_archive,
            inspect_document_path,
            save_session_recovery,
            list_session_recoveries,
            delete_session_recovery,
            clear_session_recoveries,
            save_diagnostics_log,
            get_app_runtime_info,
            // Bootloader
            start_bootloader_detection,
            stop_bootloader_detection,
            flash_bootloader_firmware,
            cancel_bootloader_flash,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
