mod bootloader;
mod mavlink_service;
mod protocol;
mod session;
mod telemetry;
mod transport;

use bootloader::BootloaderError;
use mavlink_service::{MavLinkState, ServiceCommand};
use serde::Serialize;
use serialport::{SerialPortInfo as SerialPortInfoRaw, SerialPortType};
use session::manager::SessionManager;
use session::types::{ProtocolCommandRequest, SessionConfig};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize)]
struct SerialPortInfo {
    name: String,
    port_type: String,
}

#[tauri::command]
fn list_serial_ports() -> Vec<SerialPortInfo> {
    match serialport::available_ports() {
        Ok(ports) => ports
            .into_iter()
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

#[tauri::command]
fn connect(
    state: State<'_, MavLinkState>,
    app_handle: AppHandle,
    address: String,
) -> Result<(), String> {
    match state.connect(app_handle.clone(), address) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = app_handle.emit("conn-error", format!("Connection failed: {}", e));
            Err(e)
        }
    }
}

#[tauri::command]
fn disconnect(state: State<'_, MavLinkState>) -> Result<(), String> {
    state.disconnect();
    Ok(())
}

#[tauri::command]
fn send_command(state: State<'_, MavLinkState>, command: String) -> Result<(), String> {
    match command.as_str() {
        "arm" => state.send_command(ServiceCommand::ArmDisarm(true)),
        "disarm" => state.send_command(ServiceCommand::ArmDisarm(false)),
        "rtl" => state.send_command(ServiceCommand::Rtl),
        _ => Err(format!("Unknown command: {}", command)),
    }
}

#[tauri::command]
fn set_inspector_active(state: State<'_, MavLinkState>, active: bool) -> Result<(), String> {
    state.set_inspector_active(active);
    Ok(())
}

#[tauri::command]
fn set_plot_active(state: State<'_, MavLinkState>, active: bool) -> Result<(), String> {
    state.set_plot_active(active);
    Ok(())
}

#[tauri::command]
fn open_mavlink_inspector(state: State<'_, MavLinkState>) -> Result<(), String> {
    state.set_inspector_active(true);
    Ok(())
}

// --- Generic session commands ---

#[tauri::command]
fn list_parsers(
    session_mgr: State<'_, SessionManager>,
) -> Vec<session::types::ParserDescriptor> {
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
fn send_session_protocol_command(
    session_mgr: State<'_, SessionManager>,
    request: ProtocolCommandRequest,
) -> Result<(), String> {
    session_mgr.send_session_protocol_command(request)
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
        let result = bootloader::flash_firmware(
            &port_name,
            &path,
            &handle,
            &cancel,
            Default::default(),
        );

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
                    message: msg.clone(),
                },
            );
            let _ = handle.emit("log-msg", format!("Flash error: {}", msg));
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
        .manage(MavLinkState::new())
        .manage(BootloaderState::new())
        .manage(SessionManager::new())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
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
            // Legacy MAVLink commands
            connect,
            disconnect,
            send_command,
            list_serial_ports,
            open_mavlink_inspector,
            set_inspector_active,
            set_plot_active,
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
            send_session_protocol_command,
            // Bootloader
            start_bootloader_detection,
            stop_bootloader_detection,
            flash_bootloader_firmware,
            cancel_bootloader_flash,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
