//! Shared bootloader connection types and application events.
mod detection;
mod flash;
mod wire;
pub use detection::run_detection_loop;
pub use flash::{flash_firmware, FlashFlags};

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serialport::SerialPort;
use tauri::{AppHandle, Emitter};

const MAX_TASK_LOG_ENTRIES: usize = 200;

/// One user-facing line of the current flash task. Probe and wire details are
/// emitted as `debug` bootloader logs instead and never enter this list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashLogEntry {
    pub timestamp_ms: u64,
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashProgress {
    pub revision: u64,
    pub running: bool,
    pub task_id: Option<String>,
    pub stage: String,
    /// Share of the firmware image programmed and acknowledged, 0 to 100.
    pub percent: f64,
    pub message: String,
    pub logs: Vec<FlashLogEntry>,
}

impl FlashProgress {
    fn report(&mut self, stage: &str, percent: f64, message: &str) {
        if self.stage != stage {
            push_log(&mut self.logs, "info", message);
        }
        self.stage = stage.into();
        self.percent = percent;
        self.message = message.into();
    }
}

fn push_log(logs: &mut Vec<FlashLogEntry>, level: &str, message: &str) {
    if logs.len() >= MAX_TASK_LOG_ENTRIES {
        logs.remove(0);
    }
    logs.push(FlashLogEntry {
        timestamp_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        level: level.into(),
        message: message.into(),
    });
}

#[derive(Default)]
pub struct FlashState {
    progress: Mutex<Option<FlashProgress>>,
    cancel: AtomicBool,
}

impl FlashState {
    pub fn snapshot(&self) -> Option<FlashProgress> {
        self.progress
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn is_running(&self) -> bool {
        self.progress
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .is_some_and(|progress| progress.running)
    }

    pub fn begin(&self, app: &AppHandle, task_id: Option<String>) {
        let mut state = self.progress.lock().unwrap_or_else(|p| p.into_inner());
        self.cancel.store(false, Ordering::SeqCst);
        let revision = state.as_ref().map_or(1, |last| last.revision + 1);
        let message = "Starting firmware flash...";
        let mut logs = Vec::new();
        push_log(&mut logs, "info", message);
        let progress = FlashProgress {
            revision,
            running: true,
            task_id: Some(task_id.unwrap_or_else(|| format!("px4-{revision}"))),
            stage: "starting".into(),
            percent: 0.0,
            message: message.into(),
            logs,
        };
        *state = Some(progress.clone());
        drop(state);
        let _ = app.emit("flash-progress", progress);
    }

    pub fn cancel(&self, task_id: Option<&str>) {
        let state = self.progress.lock().unwrap_or_else(|p| p.into_inner());
        if state.as_ref().is_some_and(|progress| {
            progress.running && (task_id.is_none() || progress.task_id.as_deref() == task_id)
        }) {
            self.cancel.store(true, Ordering::SeqCst);
        }
    }

    fn update(&self, app: &AppHandle, edit: impl FnOnce(&mut FlashProgress)) {
        let mut state = self.progress.lock().unwrap_or_else(|p| p.into_inner());
        let Some(progress) = state.as_mut() else {
            return;
        };
        edit(progress);
        progress.revision += 1;
        let progress = progress.clone();
        drop(state);
        let _ = app.emit("flash-progress", progress);
    }

    /// Reports the current stage. Only a stage change adds a task log line, so
    /// repeated percentage reports do not flood the log.
    fn progress(&self, app: &AppHandle, stage: &str, percent: f64, message: &str) {
        self.update(app, |progress| progress.report(stage, percent, message));
    }

    /// Records a task log line. Debug details go to application diagnostics only.
    fn log(&self, app: &AppHandle, level: &str, message: &str) {
        if level == "debug" {
            emit_log(app, level, "flash", message);
            return;
        }
        self.update(app, |progress| push_log(&mut progress.logs, level, message));
    }

    /// Ends the task. Failures keep the programmed share so the bar shows where it stopped.
    pub fn finish(&self, app: &AppHandle, stage: &str, level: &str, message: &str) {
        self.update(app, |progress| {
            push_log(&mut progress.logs, level, message);
            progress.running = false;
            progress.stage = stage.into();
            if stage == "done" {
                progress.percent = 100.0;
            }
            progress.message = message.into();
        });
    }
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
