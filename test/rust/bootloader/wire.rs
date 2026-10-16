use super::*;

#[test]
fn sync_failure_reports_attempt_count_and_last_protocol_error() {
    let message = sync_failure_message(4, Some("Serial I/O error: operation timed out"));

    assert!(message.contains("4 attempts"));
    assert!(message.contains("operation timed out"));
}

#[test]
fn mavlink_frame_marker_explains_that_application_firmware_is_running() {
    let message = unexpected_sync_byte_message(0xFE);

    assert!(message.contains("MAVLink v1"));
    assert!(message.contains("application firmware"));
}
