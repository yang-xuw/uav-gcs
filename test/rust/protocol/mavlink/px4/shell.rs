use super::*;
use serde_json::json;

fn request(command: &str, id: &str, bytes: Option<&[u8]>) -> ProtocolTxRequest {
    ProtocolTxRequest {
        command_id: format!("mavlink.shell.{command}"),
        payload: Some(json!({
            "shellId": id, "systemId": 7, "componentId": 1, "bytes": bytes,
        })),
    }
}

fn px4() -> MavlinkAdapter {
    let mut adapter = MavlinkAdapter::new();
    let heartbeat = MavMessage::HEARTBEAT(HEARTBEAT_DATA {
        autopilot: MavAutopilot::MAV_AUTOPILOT_PX4,
        ..Default::default()
    });
    adapter.on_rx(&wire(&heartbeat, 7, 1), 0);
    adapter
}

fn wire(message: &MavMessage, system_id: u8, component_id: u8) -> Vec<u8> {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id,
            component_id,
            sequence: 1,
        },
        message,
    );
    raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
}

fn decode(frame: &[u8]) -> MavMessage {
    extract_frame(frame).0.unwrap().msg
}

#[test]
fn px4_heartbeat_keeps_enum_fields_for_shell_detection() {
    let heartbeat = MavMessage::HEARTBEAT(HEARTBEAT_DATA {
        autopilot: MavAutopilot::MAV_AUTOPILOT_PX4,
        mavtype: MavType::MAV_TYPE_QUADROTOR,
        system_status: MavState::MAV_STATE_STANDBY,
        ..Default::default()
    });
    let mut adapter = MavlinkAdapter::new();
    let output = adapter.on_rx(&wire(&heartbeat, 7, 1), 1000);
    let message = &output.decoded_messages[0];
    for (key, value) in [
        ("autopilot", "MAV_AUTOPILOT_PX4"),
        ("mavtype", "MAV_TYPE_QUADROTOR"),
        ("system_status", "MAV_STATE_STANDBY"),
    ] {
        assert!(
            message.fields.iter().any(|field| matches!(field,
            DecodedField::String { key: actual_key, value: actual_value }
                if actual_key == key && actual_value == value)),
            "Missing decoded enum {key}={value}: {:?}",
            message.fields
        );
    }
    assert!(adapter.discovered_px4_targets.contains(&(7, 1)));
}

#[test]
fn decoded_command_ack_keeps_command_and_result_enums() {
    use mavlink::dialects::ardupilotmega::{MavCmd, MavResult, COMMAND_ACK_DATA};
    let ack = MavMessage::COMMAND_ACK(COMMAND_ACK_DATA {
        command: MavCmd::MAV_CMD_REQUEST_MESSAGE,
        result: MavResult::MAV_RESULT_DENIED,
        ..Default::default()
    });
    let output = MavlinkAdapter::new().on_rx(&wire(&ack, 7, 1), 1000);
    let fields = &output.decoded_messages[0].fields;
    for (key, value) in [
        ("command", "MAV_CMD_REQUEST_MESSAGE"),
        ("result", "MAV_RESULT_DENIED"),
    ] {
        assert!(
            fields.iter().any(|field| matches!(field,
            DecodedField::String { key: actual_key, value: actual_value }
                if actual_key == key && actual_value == value)),
            "Missing decoded enum {key}={value}: {fields:?}"
        );
    }
}

fn reply(data: &[u8]) -> SERIAL_CONTROL_DATA {
    let mut buffer = [0; 70];
    buffer[..data.len()].copy_from_slice(data);
    SERIAL_CONTROL_DATA {
        device: SerialControlDev::SERIAL_CONTROL_DEV_SHELL,
        flags: SerialControlFlag::SERIAL_CONTROL_FLAG_REPLY,
        target_system: GCS_SYSTEM,
        target_component: GCS_COMPONENT,
        count: data.len() as u8,
        data: buffer,
        timeout: 0,
        baudrate: 0,
    }
}

#[test]
fn shell_requires_a_discovered_px4_target_and_opens_with_heartbeat_and_prompt_request() {
    assert!(MavlinkAdapter::new()
        .build_tx(request("open", "a", None))
        .is_err());
    let frames = px4().build_tx(request("open", "a", None)).unwrap();
    assert_eq!(frames.len(), 2);
    let frame = extract_frame(&frames[0]).0.unwrap();
    assert_eq!(frame.header().system_id, GCS_SYSTEM);
    assert_eq!(frame.header().component_id, GCS_COMPONENT);
    assert!(matches!(frame.msg, MavMessage::HEARTBEAT(_)));
    let MavMessage::SERIAL_CONTROL(message) = decode(&frames[1]) else {
        panic!()
    };
    assert_eq!((message.target_system, message.target_component), (7, 1));
    assert_eq!(message.device, SerialControlDev::SERIAL_CONTROL_DEV_SHELL);
    assert_eq!(
        message.flags,
        SerialControlFlag::SERIAL_CONTROL_FLAG_EXCLUSIVE
            | SerialControlFlag::SERIAL_CONTROL_FLAG_RESPOND
    );
    assert_eq!(message.count, 1);
    assert_eq!(message.data[0], b'\n');
}

#[test]
fn an_exclusive_diagnostic_preserves_shell_ownership_and_expires() {
    let mut adapter = px4();
    let diagnostic = || {
        let mut value = request("open", "diagnostic", None);
        value.payload.as_mut().unwrap()["exclusive"] = json!(true);
        value
    };
    adapter.build_tx(request("open", "operator", None)).unwrap();
    assert!(adapter.build_tx(diagnostic()).is_err());
    adapter
        .build_tx(request("close", "operator", None))
        .unwrap();
    adapter.build_tx(diagnostic()).unwrap();
    assert!(adapter.build_tx(request("open", "operator", None)).is_err());
    let expires = adapter.shell.as_ref().unwrap().exclusive_until_ms.unwrap();
    let mut output = ProtocolOutput::new();
    adapter.shell_idle(expires, &mut output);
    assert!(adapter.shell.is_none());
    let MavMessage::SERIAL_CONTROL(release) = decode(&output.pending_tx[0]) else {
        panic!("Expected shell release");
    };
    assert!(release.flags.is_empty());
    assert!(adapter.build_tx(request("open", "operator", None)).is_ok());
}

#[test]
fn shell_splits_utf8_and_control_bytes_into_addressed_sequenced_frames_without_loss() {
    let mut adapter = px4();
    adapter.build_tx(request("open", "a", None)).unwrap();
    let bytes = "你好\r\u{3}\u{1b}[A".repeat(20).into_bytes();
    let frames = adapter
        .build_tx(request("write", "a", Some(&bytes)))
        .unwrap();
    let mut received = Vec::new();
    for (index, frame) in frames.iter().enumerate() {
        assert_eq!(
            extract_frame(frame).0.unwrap().header().sequence,
            index as u8 + 2
        );
        let MavMessage::SERIAL_CONTROL(message) = decode(frame) else {
            panic!()
        };
        assert!(message.count <= 70);
        assert_eq!((message.target_system, message.target_component), (7, 1));
        assert!(message.data[message.count as usize..]
            .iter()
            .all(|byte| *byte == 0));
        received.extend_from_slice(&message.data[..message.count as usize]);
    }
    assert_eq!(received, bytes);
    assert!(adapter
        .build_tx(request("write", "old", Some(b"reboot\n")))
        .is_err());
}

#[test]
fn shell_emits_all_reply_chunks_and_filters_echo_other_sources_and_malformed_counts() {
    let mut adapter = px4();
    let opened = adapter.build_tx(request("open", "a", None)).unwrap();
    for frame in opened {
        assert!(adapter.on_rx(&frame, 0).protocol_events.is_empty());
    }
    let first = wire(&MavMessage::SERIAL_CONTROL(reply(&[0xe4, 0xbd])), 7, 1);
    let second = wire(&MavMessage::SERIAL_CONTROL(reply(&[0xa0, 13, 10])), 7, 1);
    let output = adapter.on_rx(&[first, second].concat(), 0);
    assert!(output.decoded_messages.is_empty());
    assert!(output.channel_samples.is_empty());
    let chunks: Vec<_> = output
        .protocol_events
        .into_iter()
        .map(|event| {
            let ProtocolEvent::MavlinkShellOutput(chunk) = event else {
                panic!()
            };
            chunk
        })
        .collect();
    assert_eq!(chunks.len(), 2);
    assert_eq!(chunks[0].shell_id, "a");
    assert_eq!(chunks[0].sequence, 1);
    assert_eq!(chunks[1].sequence, 2);
    assert_eq!(
        [chunks[0].data.clone(), chunks[1].data.clone()].concat(),
        "你\r\n".as_bytes()
    );
    for (system, component) in [(8, 1), (7, 2)] {
        assert!(adapter
            .on_rx(
                &wire(
                    &MavMessage::SERIAL_CONTROL(reply(b"wrong")),
                    system,
                    component
                ),
                0
            )
            .protocol_events
            .is_empty());
    }
    for invalid in 0..5 {
        let mut message = reply(b"wrong");
        match invalid {
            0 => message.target_system = 254,
            1 => message.target_component = 191,
            2 => message.flags = SerialControlFlag::SERIAL_CONTROL_FLAG_RESPOND,
            3 => message.count = 71,
            _ => message.count = 0,
        }
        assert!(adapter
            .on_rx(&wire(&MavMessage::SERIAL_CONTROL(message), 7, 1), 0)
            .protocol_events
            .is_empty());
    }
    let mut legacy = reply(b"nsh> ");
    legacy.target_system = 0;
    legacy.target_component = 0;
    assert_eq!(
        adapter
            .on_rx(&wire(&MavMessage::SERIAL_CONTROL(legacy), 7, 1), 0)
            .protocol_events
            .len(),
        1
    );
}

#[test]
fn stale_cleanup_cannot_close_new_shell_and_heartbeats_stop_after_release() {
    let mut adapter = px4();
    adapter.build_tx(request("open", "a", None)).unwrap();
    let frames = adapter.build_tx(request("open", "b", None)).unwrap();
    let MavMessage::SERIAL_CONTROL(close) = decode(&frames[0]) else {
        panic!()
    };
    assert!(close.flags.is_empty());
    assert_eq!(close.count, 0);
    assert!(adapter
        .build_tx(request("close", "a", None))
        .unwrap()
        .is_empty());
    let due = adapter.shell.as_ref().unwrap().next_heartbeat_ms;
    assert!(adapter.on_idle(due - 1).pending_tx.is_empty());
    assert!(matches!(
        decode(&adapter.on_idle(due).pending_tx[0]),
        MavMessage::HEARTBEAT(_)
    ));
    assert!(adapter.on_idle(due + 1).pending_tx.is_empty());
    let frames = adapter.build_tx(request("close", "b", None)).unwrap();
    assert_eq!(frames.len(), 1);
    let MavMessage::SERIAL_CONTROL(close) = decode(&frames[0]) else {
        panic!()
    };
    assert!(close.flags.is_empty());
    assert!(adapter.on_idle(due + 2000).pending_tx.is_empty());
    assert!(adapter
        .on_rx(&wire(&MavMessage::SERIAL_CONTROL(reply(b"late")), 7, 1), 0)
        .protocol_events
        .is_empty());
}
