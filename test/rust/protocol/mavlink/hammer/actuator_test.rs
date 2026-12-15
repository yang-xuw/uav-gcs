use super::*;
use crate::protocol::mavlink::codec::{extract_packet, Packet};

fn device() -> MavlinkAdapter {
    let mut adapter = MavlinkAdapter::new();
    adapter
        .parameters
        .heartbeats
        .insert((2, 1), (false, now_millis()));
    adapter.parameters.hammer.target = (2, 1);
    adapter.parameters.hammer.records.insert(
        0x300,
        MavlinkParameterValueEvent {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            name: "motor.count".into(),
            value: json!(4),
            param_type: "HAMMER_PARAM_TYPE_3".into(),
            param_index: 0,
            param_count: 1,
            timestamp_ms: now_millis(),
            system_id: 2,
            component_id: 1,
            protocol: Some("hammer".into()),
            parameter_id: Some(0x300),
            element_count: Some(1),
            value_size: Some(4),
            metadata: None,
            read_error: None,
        },
    );
    adapter
}

fn command(action: &str, value: f32) -> ProtocolTxRequest {
    let mut motors = [0.0; 16];
    motors[0] = value;
    motors[15] = 0.25;
    let mut servos = [0.0; 16];
    servos[2] = -0.5;
    ProtocolTxRequest {
        command_id: format!("mavlink.actuator-test.{action}"),
        payload: Some(json!({
            "systemId": 2, "componentId": 1, "motorValue": motors, "servoAngle": servos,
            "motorMask": 0x8001, "servoMask": 4,
        })),
    }
}

fn decode(bytes: &[u8]) -> HAMMER_ACTUATOR_TEST_DATA {
    let (Some(Packet::Hammer(frame)), _) = extract_packet(bytes) else {
        panic!("Expected Hammer frame");
    };
    let dialect::MavMessage::HAMMER_ACTUATOR_TEST(data) = frame.msg else {
        panic!("Expected test targets");
    };
    data
}

fn ack(adapter: &mut MavlinkAdapter, system: u8, host: u8, result: u8) -> ProtocolOutput {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: system,
            component_id: 1,
            sequence: 1,
        },
        &dialect::MavMessage::HAMMER_ACTUATOR_TEST_ACK(HAMMER_ACTUATOR_TEST_ACK_DATA {
            target_system: host,
            target_component: HOST_COMPONENT,
            result: FromPrimitive::from_u8(result).unwrap(),
        }),
    );
    adapter.on_rx(
        &raw.as_slice()[..12 + raw.payload_length() as usize],
        now_millis(),
    )
}

#[test]
fn sends_latest_complete_targets_at_twenty_hz_without_writing_parameters() {
    let mut adapter = device();
    let frames = adapter.build_tx(command("start", 0.1)).unwrap();
    let sent = decode(&frames[0]);
    assert_eq!(
        (sent.target_system, sent.target_component, sent.timeout_ms),
        (2, 1, 500)
    );
    assert_eq!((sent.motor_mask, sent.servo_mask), (0x8001, 4));
    assert_eq!(sent.motor_value[15], 0.25);
    assert_eq!(sent.servo_angle[2], -0.5);
    let now = adapter.actuator_test.running.as_ref().unwrap().updated_at;
    assert!(adapter.on_idle(now + 49).pending_tx.is_empty());
    assert!(adapter.build_tx(command("update", 0.2)).unwrap().is_empty());
    assert!(adapter.build_tx(command("update", 0.3)).unwrap().is_empty());
    let frames = adapter.on_idle(now + 50).pending_tx;
    assert_eq!(frames.len(), 1);
    assert_eq!(decode(&frames[0]).motor_value[0], 0.3);
    assert_eq!(adapter.parameters.hammer.records[&0x300].value, json!(4));
}

#[test]
fn stop_cancels_periodic_sends_and_updates_cannot_restart_it() {
    let mut adapter = device();
    adapter.build_tx(command("start", 0.1)).unwrap();
    let now = now_millis();
    let stop = decode(&adapter.build_tx(command("stop", 0.0)).unwrap()[0]);
    assert_eq!(stop.timeout_ms, 0);
    assert_eq!((stop.motor_mask, stop.servo_mask), (0, 0));
    assert!(adapter.on_idle(now + 100).pending_tx.is_empty());
    assert!(adapter.build_tx(command("update", 0.2)).is_err());
    assert!(adapter.build_tx(command("stop", 0.0)).unwrap().is_empty());
}

#[test]
fn missing_ui_updates_and_missing_acks_both_stop_the_native_sender() {
    for ui_missing in [true, false] {
        let mut adapter = device();
        adapter.build_tx(command("start", 0.1)).unwrap();
        let now = adapter.actuator_test.running.as_ref().unwrap().updated_at;
        if !ui_missing {
            adapter.actuator_test.running.as_mut().unwrap().updated_at = now + 900;
        }
        let output = adapter.on_idle(now + if ui_missing { 500 } else { 1000 });
        assert_eq!(decode(&output.pending_tx[0]).timeout_ms, 0);
        assert!(!adapter.actuator_test.active());
        let error = adapter.build_tx(command("update", 0.2)).unwrap_err();
        assert!(error.contains(if ui_missing {
            "view"
        } else {
            "acknowledgement"
        }));
    }
}

#[test]
fn accepts_acks_only_from_the_selected_device_and_stops_on_rejection() {
    let mut adapter = device();
    adapter.build_tx(command("start", 0.1)).unwrap();
    assert!(ack(&mut adapter, 3, HOST_SYSTEM, 2).pending_tx.is_empty());
    assert!(ack(&mut adapter, 2, 5, 2).pending_tx.is_empty());
    assert!(adapter.actuator_test.active());
    assert!(ack(&mut adapter, 2, HOST_SYSTEM, 0).pending_tx.is_empty());
    let output = ack(&mut adapter, 2, HOST_SYSTEM, 1);
    assert_eq!(decode(&output.pending_tx[0]).timeout_ms, 0);
    assert!(!adapter.actuator_test.active());
    assert!(adapter
        .build_tx(command("update", 0.2))
        .unwrap_err()
        .contains("rejected"));
}

#[test]
fn rejects_armed_devices_and_invalid_values_and_clears_on_disconnect() {
    let mut adapter = device();
    assert!(adapter.build_tx(command("start", 1.5)).is_err());
    adapter
        .parameters
        .heartbeats
        .insert((2, 1), (true, now_millis()));
    assert!(adapter.build_tx(command("start", 0.1)).is_err());
    adapter
        .parameters
        .heartbeats
        .insert((2, 1), (false, now_millis()));
    adapter.build_tx(command("start", 0.1)).unwrap();
    assert!(adapter
        .handle_param_set(None)
        .unwrap_err()
        .contains("Stop actuator"));
    assert!(adapter
        .start_parameter_batch(None)
        .unwrap_err()
        .contains("Stop actuator"));
    adapter
        .parameters
        .heartbeats
        .insert((2, 1), (true, now_millis()));
    assert_eq!(
        decode(&adapter.on_idle(now_millis()).pending_tx[0]).timeout_ms,
        0
    );
    adapter.on_disconnect();
    assert!(adapter.on_idle(now_millis() + 50).pending_tx.is_empty());
    assert!(adapter.build_tx(command("update", 0.1)).is_err());
}

fn timed_command(action: &str, test_id: &str, duration_ms: Option<u32>) -> ProtocolTxRequest {
    timed_values(action, test_id, duration_ms, 0.1)
}

fn timed_values(
    action: &str,
    test_id: &str,
    duration_ms: Option<u32>,
    value: f32,
) -> ProtocolTxRequest {
    let mut request = command(action, value);
    let payload = request.payload.as_mut().unwrap();
    payload["testId"] = json!(test_id);
    if let Some(duration_ms) = duration_ms {
        payload["durationMs"] = json!(duration_ms);
    }
    request
}

#[test]
fn timed_test_refreshes_short_frames_until_its_deadline() {
    let mut adapter = device();
    let frames = adapter
        .build_tx(timed_command("start", "timed-test", Some(900)))
        .unwrap();
    assert_eq!(decode(&frames[0]).timeout_ms, 500);
    let now = adapter.actuator_test.running.as_ref().unwrap().updated_at;
    ack(&mut adapter, 2, HOST_SYSTEM, 0);
    let resent = adapter.on_idle(now + 50).pending_tx;
    assert_eq!(decode(&resent[0]).timeout_ms, 500);
    assert_eq!(decode(&resent[0]).motor_value[0], 0.1);
    let stop = adapter.on_idle(now + 900).pending_tx;
    assert_eq!(decode(&stop[0]).timeout_ms, 0);
    assert!(adapter
        .build_tx(timed_command("verify", "timed-test", None))
        .unwrap()
        .is_empty());
}

#[test]
fn timed_test_accepts_long_durations_and_updates_by_its_own_id() {
    let mut adapter = device();
    adapter
        .build_tx(timed_command("start", "timed-test", Some(600_000)))
        .unwrap();
    let started = adapter.actuator_test.running.as_ref().unwrap().started_at;
    assert!(adapter
        .build_tx(timed_values("update", "another-test", None, 0.3))
        .is_err());
    assert!(adapter.build_tx(command("update", 0.3)).is_err());
    assert!(adapter
        .build_tx(timed_values("update", "timed-test", Some(0), 0.3))
        .is_err());
    assert!(adapter
        .build_tx(timed_values("update", "timed-test", Some(2000), 0.3))
        .unwrap()
        .is_empty());
    let running = adapter.actuator_test.running.as_ref().unwrap();
    assert_eq!(running.target.motor_value[0], 0.3);
    assert!(running.timed.as_ref().unwrap().deadline >= started + 2000);
    ack(&mut adapter, 2, HOST_SYSTEM, 0);
    assert_eq!(
        decode(&adapter.on_idle(started + 600).pending_tx[0]).motor_value[0],
        0.3
    );
    assert!(adapter.actuator_test.active());
}

#[test]
fn timed_test_requires_its_own_stop_and_an_actuator_acknowledgement() {
    let mut adapter = device();
    adapter
        .build_tx(timed_command("start", "timed-test", Some(600)))
        .unwrap();
    assert!(adapter.build_tx(command("stop", 0.0)).unwrap().is_empty());
    assert!(adapter
        .build_tx(timed_command("stop", "another-test", None))
        .unwrap()
        .is_empty());
    assert!(adapter.actuator_test.active());
    let now = adapter.actuator_test.running.as_ref().unwrap().updated_at;
    adapter.on_idle(now + 600);
    assert!(adapter
        .build_tx(timed_command("verify", "timed-test", None))
        .unwrap_err()
        .contains("acknowledgement"));
}
