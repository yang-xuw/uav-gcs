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
fn automatic_detection_probes_every_serial_port_regardless_of_usb_id() {
    let bluetooth = SerialPortInfo {
        port_name: "COM3".into(),
        port_type: SerialPortType::BluetoothPort,
    };
    let candidates = candidates(
        vec![
            port("COM1", 0x1234, None),
            bluetooth,
            port("COM2", 0xcafe, None),
        ],
        None,
        None,
    );
    let names: Vec<_> = candidates
        .iter()
        .map(|identity| identity.port.as_str())
        .collect();
    assert_eq!(names, ["COM1", "COM2"]);
}

#[test]
fn a_fixed_port_must_match_exactly_one_port() {
    let two = vec![
        Identity::from_port(&port("COM1", 0xcafe, None)),
        Identity::from_port(&port("COM2", 0xcafe, None)),
    ];
    assert!(select_candidate(&two).is_err());
    assert_eq!(select_candidate(&two[..1]).unwrap().unwrap().port, "COM1");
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
    );
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].port, "COM9");
    assert!(candidates(
        vec![port("COM2", 0xcafe, Some("board-b"))],
        Some("COM2"),
        Some(&first)
    )
    .is_empty());
}

#[test]
fn manual_and_anonymous_ports_do_not_fall_back_to_another_port() {
    let first = Identity::from_port(&port("COM2", 0xcafe, None));
    let found = candidates(vec![port("COM9", 0xcafe, None)], None, Some(&first));
    assert_eq!(found[0].port, "COM2");
    let manual = candidates(vec![], Some("/dev/ttyACM7"), None);
    assert_eq!(manual[0].port, "/dev/ttyACM7");
}

fn usb(port: &str, product: (u16, u16), serial: Option<&str>, location: Option<&str>) -> UsbPort {
    UsbPort {
        port: port.to_owned(),
        vid: product.0,
        pid: product.1,
        serial: serial.map(str::to_owned),
        locations: location.into_iter().map(str::to_owned).collect(),
    }
}

const APPLICATION: (u16, u16) = (0x1234, 0x5678);
/// Any USB ID: tracking must not depend on a particular bootloader VID/PID.
const BOOTLOADER: (u16, u16) = (0x2fe3, 0x0100);
const SAME_USB: &str = "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(3)";
const OTHER_USB: &str = "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(4)";

#[test]
fn follows_the_two_interface_application_to_its_new_bootloader_com_port() {
    let console = usb("COM68", APPLICATION, Some("APP"), Some(SAME_USB));
    let mavlink = usb("COM69", APPLICATION, Some("APP"), Some(SAME_USB));
    let old_bootloader = usb("COM71", BOOTLOADER, Some("APP"), Some(OTHER_USB));
    let selected = usb("COM72", BOOTLOADER, Some("BOOT"), Some(SAME_USB));
    let baseline = vec![console, mavlink.clone(), old_bootloader.clone()];
    let mut tracker = Tracker::capture("COM69", baseline.clone()).unwrap();
    assert!(tracker.candidates(&baseline).is_empty());
    assert!(tracker
        .candidates(&[old_bootloader.clone(), mavlink, selected.clone()])
        .is_empty());
    assert!(tracker.candidates(&[old_bootloader.clone()]).is_empty());
    let found = tracker.candidates(&[old_bootloader, selected.clone()]);
    assert_eq!(found, vec![selected.clone()]);
    let another = usb("COM81", BOOTLOADER, Some("OTHER-BOARD"), Some(SAME_USB));
    assert!(!selected.same_device(&another));
    let application = usb("COM82", APPLICATION, Some("BOOT"), Some(SAME_USB));
    assert!(!selected.same_device(&application));
    let reconnected = usb("COM80", BOOTLOADER, Some("BOOT"), Some(SAME_USB));
    assert!(selected.same_device(&reconnected));
}

#[test]
fn tracking_uses_a_shared_usb_serial_when_location_evidence_is_unavailable() {
    let app = usb("COM68", APPLICATION, Some("unit-a"), None);
    let other = usb("COM71", BOOTLOADER, Some("unit-b"), None);
    let found = usb("COM72", BOOTLOADER, Some("unit-a"), None);
    let mut tracker = Tracker::capture("COM68", vec![app, other.clone()]).unwrap();
    assert!(tracker.candidates(&[other.clone()]).is_empty());
    assert_eq!(tracker.candidates(&[found.clone(), other]), vec![found]);
    assert!(Tracker::capture("COM68", vec![usb("COM68", APPLICATION, None, None)]).is_err());
}

#[test]
fn tracking_ignores_preexisting_ports_and_probes_every_new_port() {
    let app = usb("COM68", APPLICATION, Some("unit-a"), None);
    let preexisting = usb("COM71", BOOTLOADER, Some("unit-a"), None);
    let mut tracker = Tracker::capture("COM68", vec![app, preexisting.clone()]).unwrap();
    assert!(tracker.candidates(&[preexisting.clone()]).is_empty());
    let newer = usb("COM72", BOOTLOADER, Some("unit-a"), None);
    assert_eq!(
        tracker.candidates(&[preexisting, newer.clone()]),
        vec![newer.clone()]
    );
    // A device may expose several new interfaces; GET_INFO decides which one answers.
    let another = usb("COM73", APPLICATION, Some("unit-a"), None);
    assert_eq!(
        tracker.candidates(&[newer.clone(), another.clone()]),
        vec![newer, another]
    );
}
