use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};

struct DropProbe(Arc<AtomicBool>);

impl Drop for DropProbe {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn device(port: &str) -> BootloaderFound {
    BootloaderFound {
        port: port.to_string(),
        bl_rev: 5,
        board_id: 9,
        board_rev: 1,
        flash_size: 2 * 1024 * 1024,
    }
}

#[test]
fn detected_port_is_retained_until_matching_flash_handoff() {
    let dropped = Arc::new(AtomicBool::new(false));
    let slot = Mutex::new(Some(BootloaderConnection::new(
        device("COM7"),
        DropProbe(dropped.clone()),
    )));

    let connection = take_matching_connection(&slot, "COM7").expect("matching retained connection");

    assert!(slot.lock().unwrap().is_none());
    assert!(!dropped.load(Ordering::SeqCst));
    drop(connection);
    assert!(dropped.load(Ordering::SeqCst));
}

#[test]
fn different_port_does_not_steal_retained_connection() {
    let dropped = Arc::new(AtomicBool::new(false));
    let slot = Mutex::new(Some(BootloaderConnection::new(
        device("COM7"),
        DropProbe(dropped.clone()),
    )));

    assert!(take_matching_connection(&slot, "COM8").is_none());
    assert!(slot.lock().unwrap().is_some());
    assert!(!dropped.load(Ordering::SeqCst));
}

#[test]
fn progress_reports_log_stage_changes_only() {
    let mut progress = FlashProgress {
        revision: 1,
        running: true,
        task_id: None,
        stage: "starting".into(),
        percent: 0.0,
        message: String::new(),
        logs: Vec::new(),
    };

    progress.report("programming", 0.0, "Writing firmware: 0 / 1024 KiB");
    for percent in [10.0, 20.0, 30.0] {
        progress.report("programming", percent, "Writing firmware");
    }
    progress.report("verifying", 100.0, "Verifying CRC...");

    let messages: Vec<_> = progress
        .logs
        .iter()
        .map(|entry| entry.message.as_str())
        .collect();
    assert_eq!(
        messages,
        ["Writing firmware: 0 / 1024 KiB", "Verifying CRC..."]
    );
    assert_eq!(progress.percent, 100.0);
}

#[test]
fn task_log_is_bounded() {
    let mut logs = Vec::new();
    for index in 0..(MAX_TASK_LOG_ENTRIES + 5) {
        push_log(&mut logs, "info", &index.to_string());
    }
    assert_eq!(logs.len(), MAX_TASK_LOG_ENTRIES);
    assert_eq!(logs[0].message, "5");
}
