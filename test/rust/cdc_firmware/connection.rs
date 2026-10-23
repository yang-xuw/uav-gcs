use super::*;
use serialport::UsbPortInfo;

fn port(name: &str, vid: u16, serial: Option<&str>) -> SerialPortInfo {
    SerialPortInfo {
        port_name: name.into(),
        port_type: SerialPortType::UsbPort(UsbPortInfo {
            vid,
            pid: 0x1004,
            serial_number: serial.map(str::to_owned),
            manufacturer: None,
            product: None,
        }),
    }
}

#[test]
fn automatic_detection_only_targets_the_documented_vid_pid_and_rejects_ambiguity() {
    let candidates = candidates(
        vec![port("COM1", 0x1234, None), port("COM2", 0xcafe, None)],
        None,
        None,
    )
    .unwrap();
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].port, "COM2");
    assert!(super::candidates(
        vec![port("COM1", 0xcafe, None), port("COM2", 0xcafe, None)],
        None,
        None
    )
    .is_err());
}

#[test]
fn reconnection_follows_usb_identity_without_switching_to_another_board() {
    let first = Identity::from_port(&port("COM2", 0xcafe, Some("board-a")));
    let found = candidates(
        vec![
            port("COM2", 0xcafe, Some("board-b")),
            port("COM9", 0xcafe, Some("board-a")),
        ],
        Some("COM2"),
        Some(&first),
    )
    .unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].port, "COM9");
    assert!(candidates(
        vec![port("COM2", 0xcafe, Some("board-b"))],
        Some("COM2"),
        Some(&first)
    )
    .unwrap()
    .is_empty());
}

#[test]
fn manual_and_anonymous_ports_do_not_fall_back_to_another_port() {
    let first = Identity::from_port(&port("COM2", 0xcafe, None));
    let found = candidates(vec![port("COM9", 0xcafe, None)], None, Some(&first)).unwrap();
    assert_eq!(found[0].port, "COM2");
    let manual = candidates(vec![], Some("/dev/ttyACM7"), None).unwrap();
    assert_eq!(manual[0].port, "/dev/ttyACM7");
}
