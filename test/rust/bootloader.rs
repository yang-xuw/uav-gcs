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
