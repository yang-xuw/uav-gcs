use super::*;

fn vectors() -> Vec<Value> {
    let fixture: Value = serde_json::from_str(include_str!("actuator_test_vectors.json")).unwrap();
    fixture["vectors"].as_array().unwrap().clone()
}

fn frame_bytes(vector: &Value) -> Vec<u8> {
    vector["frame_hex"]
        .as_str()
        .unwrap()
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
        .collect()
}

fn check_fields(message: &dialect::MavMessage, expected: &Value) {
    let (system, component) = match message {
        dialect::MavMessage::HAMMER_ACTUATOR_TEST(data) => {
            assert_eq!(u64::from(data.motor_mask), expected["motor_mask"]);
            assert_eq!(u64::from(data.servo_mask), expected["servo_mask"]);
            assert_eq!(u64::from(data.timeout_ms), expected["timeout_ms"]);
            for (name, values) in [
                ("motor_value", &data.motor_value),
                ("servo_angle", &data.servo_angle),
            ] {
                let expected = expected[name].as_array().unwrap();
                assert_eq!(values.len(), expected.len());
                for (actual, expected) in values.iter().zip(expected) {
                    assert_eq!(*actual, expected.as_f64().unwrap() as f32, "{name}");
                }
            }
            (data.target_system, data.target_component)
        }
        dialect::MavMessage::HAMMER_ACTUATOR_TEST_ACK(data) => {
            assert_eq!(data.result as u64, expected["result"]);
            (data.target_system, data.target_component)
        }
        _ => panic!("Unexpected fixture message"),
    };
    assert_eq!(u64::from(system), expected["target_system"]);
    assert_eq!(u64::from(component), expected["target_component"]);
}

#[test]
fn generated_test_messages_match_independent_c_and_python_frames() {
    for vector in vectors() {
        let bytes = frame_bytes(&vector);
        let id = vector["message_id"].as_u64().unwrap() as u32;
        let expected_length = match id {
            200010 => 136,
            200011 => 3,
            _ => panic!("Unexpected message ID"),
        };
        assert_eq!(vector["full_payload_length"], expected_length);
        assert!(
            mavlink::dialects::ardupilotmega::MavMessage::default_message_from_id(id).is_none()
        );
        let (Some(Packet::Hammer(frame)), consumed) = extract_packet(&bytes) else {
            panic!("Could not decode {}", vector["case"]);
        };
        assert_eq!(consumed, bytes.len());
        assert_eq!(frame.msg.message_id(), id);
        assert_eq!(
            frame.msg.message_name(),
            vector["message"].as_str().unwrap()
        );
        assert_eq!(
            u64::from(dialect::MavMessage::extra_crc(id)),
            vector["crc_extra"]
        );
        let header = frame.header();
        assert_eq!(u64::from(header.system_id), vector["header"]["system_id"]);
        assert_eq!(
            u64::from(header.component_id),
            vector["header"]["component_id"]
        );
        assert_eq!(u64::from(header.sequence), vector["header"]["sequence"]);
        check_fields(&frame.msg, &vector["fields"]);
        let mut encoded = MAVLinkV2MessageRaw::new();
        encoded.serialize_message(header, &frame.msg);
        assert_eq!(
            &encoded.as_slice()[..12 + encoded.payload_length() as usize],
            bytes,
            "{} differs from the independent encoder",
            vector["case"]
        );
        if vector["case"] == "accepted" {
            assert_eq!(
                bytes[1], 2,
                "ACCEPTED=0 is restored from the truncated tail"
            );
        }
    }
}

#[test]
fn definitions_do_not_send_commands_or_publish_test_targets_as_telemetry() {
    let mut adapter = MavlinkAdapter::new();
    for vector in vectors() {
        let output = adapter.on_rx(&frame_bytes(&vector), now_millis());
        assert!(output.pending_tx.is_empty());
        assert!(output.protocol_events.is_empty());
        assert!(output.decoded_messages.is_empty());
        assert!(output.channel_samples.is_empty());
    }
}
