mod mavlink_service;
mod telemetry;

use mavlink_service::{MavLinkState, ServiceCommand};
use serde::Serialize;
use serialport::{SerialPortInfo as SerialPortInfoRaw, SerialPortType};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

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
fn open_mavlink_inspector(app_handle: AppHandle) -> Result<(), String> {
    if let Some(window) = app_handle.get_webview_window("mavlink-inspector") {
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }

    WebviewWindowBuilder::new(
        &app_handle,
        "mavlink-inspector",
        WebviewUrl::App("index.html?view=mavlink-inspector".into()),
    )
    .title("MAVLink Inspector")
    .inner_size(980.0, 720.0)
    .min_inner_size(760.0, 520.0)
    .resizable(true)
    .build()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(MavLinkState::new())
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
            connect,
            disconnect,
            send_command,
            list_serial_ports,
            open_mavlink_inspector
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
