use super::*;
use serialport::UsbPortInfo;

#[test]
fn failed_port_is_backed_off_without_delaying_a_new_port() {
    let now = Instant::now();
    let base = Duration::from_millis(250);
    let mut backoff = ProbeBackoff::new(base, Duration::from_secs(2));

    assert!(backoff.should_probe("COM65", now));
    backoff.record_failure("COM65", now);

    assert!(!backoff.should_probe("COM65", now + Duration::from_millis(50)));
    assert!(backoff.should_probe("COM23", now + Duration::from_millis(50)));
    assert!(backoff.should_probe("COM65", now + base));

    for _ in 0..8 {
        backoff.record_failure("COM65", now);
    }
    assert!(backoff.should_probe("COM65", now + Duration::from_secs(2)));
    backoff.reset("COM65");
    assert!(backoff.should_probe("COM65", now));
}

#[test]
fn newly_enumerated_ports_are_probed_before_known_ports() {
    let known = HashSet::from(["COM65".to_string()]);
    let mut ports = vec!["COM65".to_string(), "COM23".to_string()];

    prioritize_new(&mut ports, &known, String::as_str);

    assert_eq!(ports, vec!["COM23", "COM65"]);
}

#[test]
fn usb_and_flight_controller_ports_are_candidates_but_bluetooth_is_not() {
    let usb = SerialPortInfo {
        port_name: "COM9".into(),
        port_type: SerialPortType::UsbPort(UsbPortInfo {
            vid: 0x1234,
            pid: 0x5678,
            serial_number: None,
            manufacturer: None,
            product: Some("Any device".into()),
        }),
    };
    let acm = SerialPortInfo {
        port_name: "/dev/ttyACM0".into(),
        port_type: SerialPortType::Unknown,
    };
    let bluetooth = SerialPortInfo {
        port_name: "COM4".into(),
        port_type: SerialPortType::BluetoothPort,
    };
    let legacy = SerialPortInfo {
        port_name: "/dev/ttyS0".into(),
        port_type: SerialPortType::Unknown,
    };
    assert!(is_candidate(&usb));
    assert!(is_candidate(&acm));
    assert!(!is_candidate(&bluetooth));
    assert!(!is_candidate(&legacy));
}
