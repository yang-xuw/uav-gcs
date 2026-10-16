//! Shared bootloader connection types and application events.
mod detection;
mod flash;
mod wire;
pub use detection::run_detection_loop;
pub use flash::flash_firmware;

use std::sync::{Arc, Mutex};

use serde::Serialize;
use serialport::SerialPort;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashProgress {
    pub stage: String,
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootloaderLog {
    pub level: String,
    pub phase: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootloaderFound {
    pub port: String,
    pub bl_rev: u32,
    pub board_id: u32,
    pub board_rev: u32,
    pub flash_size: u32,
}

pub struct BootloaderConnection<P> {
    pub info: BootloaderFound,
    port: P,
}

impl<P> BootloaderConnection<P> {
    pub fn new(info: BootloaderFound, port: P) -> Self {
        Self { info, port }
    }

    pub fn into_port(self) -> P {
        self.port
    }
}

pub type RetainedBootloaderConnection = BootloaderConnection<Box<dyn SerialPort>>;
pub type SharedBootloaderConnection = Arc<Mutex<Option<RetainedBootloaderConnection>>>;

pub fn take_matching_connection<P>(
    slot: &Mutex<Option<BootloaderConnection<P>>>,
    port_name: &str,
) -> Option<BootloaderConnection<P>> {
    let mut connection = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if connection
        .as_ref()
        .is_some_and(|retained| retained.info.port == port_name)
    {
        connection.take()
    } else {
        None
    }
}

pub fn take_retained_connection(
    slot: &SharedBootloaderConnection,
    port_name: Option<&str>,
) -> Option<RetainedBootloaderConnection> {
    match port_name {
        Some(port_name) => take_matching_connection(slot, port_name),
        None => slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take(),
    }
}

#[derive(Debug)]
pub enum BootloaderError {
    Io(std::io::Error),
    Protocol(String),
    CrcMismatch { local: u32, board: u32 },
    Cancelled,
}

impl std::fmt::Display for BootloaderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BootloaderError::Io(e) => write!(f, "Serial I/O error: {}", e),
            BootloaderError::Protocol(msg) => write!(f, "{}", msg),
            BootloaderError::CrcMismatch { local, board } => {
                write!(
                    f,
                    "CRC mismatch: local=0x{:08X}, board=0x{:08X}",
                    local, board
                )
            }
            BootloaderError::Cancelled => write!(f, "Cancelled by user"),
        }
    }
}

impl From<std::io::Error> for BootloaderError {
    fn from(e: std::io::Error) -> Self {
        BootloaderError::Io(e)
    }
}

impl From<serialport::Error> for BootloaderError {
    fn from(e: serialport::Error) -> Self {
        BootloaderError::Io(e.into())
    }
}

fn emit_progress(app_handle: &AppHandle, stage: &str, percent: f64, message: &str) {
    let _ = app_handle.emit(
        "flash-progress",
        FlashProgress {
            stage: stage.to_string(),
            percent,
            message: message.to_string(),
        },
    );
    emit_log(app_handle, "info", stage, message);
}

pub fn emit_log(app_handle: &AppHandle, level: &str, phase: &str, message: &str) {
    let _ = app_handle.emit(
        "bootloader-log",
        BootloaderLog {
            level: level.to_string(),
            phase: phase.to_string(),
            message: message.to_string(),
        },
    );
}

#[cfg(test)]
#[path = "../../test/rust/bootloader.rs"]
mod tests;
