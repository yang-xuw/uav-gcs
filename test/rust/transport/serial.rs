use super::*;

#[test]
fn reports_serial_open_failure_with_port_and_baud_rate() {
    let path = "/dev/uav-gcs-port-that-does-not-exist";
    let error = SerialTransport::open(path, 115_200)
        .err()
        .expect("nonexistent serial port should fail");

    assert!(error.contains(path));
    assert!(error.contains("115200"));
}
