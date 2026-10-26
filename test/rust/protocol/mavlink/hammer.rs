use super::super::codec::{extract_packet, Packet};
use super::*;
use std::collections::VecDeque;

#[path = "hammer/actuator_test_messages.rs"]
mod actuator_test_messages;
#[path = "hammer/bulk.rs"]
mod bulk;

fn request(frame: &[u8]) -> Request {
    let length = frame.len();
    let (Some(Packet::Hammer(frame)), consumed) = extract_packet(frame) else {
        panic!("Expected Hammer frame");
    };
    assert_eq!(consumed, length);
    let dialect::MavMessage::HAMMER_PARAM_REQUEST(request) = frame.msg else {
        panic!("Expected request");
    };
    request
}
fn answer(
    request: &Request,
    kind: u8,
    count: u16,
    result: u8,
    bytes: &[u8],
    stable: u16,
    total: u16,
) -> Response {
    let mut response = Response {
        request_id: request.request_id,
        offset: request.offset,
        operation: request.operation,
        field: request.field,
        target_system: HOST_SYSTEM,
        target_component: HOST_COMPONENT,
        parameter: stable,
        param_count: total,
        mavtype: FromPrimitive::from_u8(kind).unwrap(),
        element_count: count,
        value_size: count * values::width(kind).unwrap_or(0) as u16,
        result: FromPrimitive::from_u8(result).unwrap(),
        total_size: bytes.len() as u32,
        ..Default::default()
    };
    if result == 0 || result == 6 {
        let start = request.offset as usize;
        let end = (start + 224).min(bytes.len());
        response.length = (end - start) as u8;
        response.data[..end - start].copy_from_slice(&bytes[start..end]);
    }
    response
}
fn receive(adapter: &mut MavlinkAdapter, response: Response) -> ProtocolOutput {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: 1,
            component_id: 1,
            sequence: 9,
        },
        &dialect::MavMessage::HAMMER_PARAM_RESPONSE(response),
    );
    let bytes = &raw.as_slice()[..12 + raw.payload_length() as usize];
    let mut all = ProtocolOutput::new();
    for chunk in bytes.chunks(7) {
        let mut output = adapter.on_rx(chunk, now_millis());
        all.protocol_events.append(&mut output.protocol_events);
        all.pending_tx.append(&mut output.pending_tx);
    }
    all
}
struct Definition {
    id: u16,
    name: String,
    kind: u8,
    count: u16,
    bytes: Vec<u8>,
}
fn fetch(definitions: &[Definition]) -> (MavlinkAdapter, Vec<MavlinkParameterValueEvent>) {
    let mut adapter = MavlinkAdapter::new();
    let frames = adapter
        .start_parameter_refresh(Some(
            &json!({ "systemId": 1, "componentId": 1, "protocol": "hammer" }),
        ))
        .unwrap();
    let mut queue: VecDeque<_> = frames.into();
    let mut records = vec![];
    let mut turns = 0;
    while let Some(frame) = queue.pop_front() {
        turns += 1;
        assert!(turns < 200, "Download failed to converge");
        let request = request(&frame);
        if request.operation as u8 == 3 {
            let output = receive(&mut adapter, answer(&request, 0, 0, 9, &[], 0, 0));
            queue.extend(output.pending_tx);
            continue;
        }
        let definition = if request.operation as u8 == 0 {
            &definitions[request.parameter as usize]
        } else {
            definitions
                .iter()
                .find(|def| def.id == request.parameter)
                .unwrap()
        };
        let description = format!("{}中文说明", "a".repeat(223));
        let data = match request.field as u8 {
            1 => definition.name.as_bytes(),
            2 => b"m/s",
            3 => description.as_bytes(),
            0 | 4 => definition.bytes.as_slice(),
            _ => &[],
        };
        let response = if request.field as u8 >= 5 {
            // Error replies may omit all parameter metadata, including ID/count/type.
            answer(&request, 0, 0, 10, &[], 0, 0)
        } else {
            answer(
                &request,
                definition.kind,
                definition.count,
                0,
                data,
                definition.id,
                definitions.len() as u16,
            )
        };
        let output = receive(&mut adapter, response);
        assert!(
            output.pending_tx.len() <= 1,
            "Only one request may be outstanding"
        );
        queue.extend(output.pending_tx);
        for event in output.protocol_events {
            if let ProtocolEvent::MavlinkParameter(record) = event {
                records.push(record);
            }
        }
    }
    assert_eq!(adapter.parameters.hammer.records.len(), definitions.len());
    (adapter, records)
}
fn one() -> Definition {
    Definition {
        id: 42,
        name: "control.rate.kp".into(),
        kind: 6,
        count: 1,
        bytes: 1.5f32.to_le_bytes().to_vec(),
    }
}

#[test]
fn reads_and_writes_complete_48_element_motor_geometry_arrays() {
    let mut values = (0..48)
        .map(|index| index as f32 * 0.25 - 6.0)
        .collect::<Vec<_>>();
    let definitions = [
        Definition {
            id: 0x850,
            name: "motor.output[0].tilt_axes".into(),
            kind: 6,
            count: 48,
            bytes: values
                .iter()
                .flat_map(|value| value.to_le_bytes())
                .collect(),
        },
        Definition {
            id: 0x860,
            name: "motor.output[0].tilt_origins".into(),
            kind: 6,
            count: 48,
            bytes: values
                .iter()
                .flat_map(|value| value.to_le_bytes())
                .collect(),
        },
    ];
    let (mut adapter, records) = fetch(&definitions);
    for id in [0x850, 0x860] {
        let record = records
            .iter()
            .rev()
            .find(|record| record.parameter_id == Some(id))
            .unwrap();
        assert_eq!(record.element_count, Some(48));
        assert_eq!(record.value_size, Some(192));
        assert_eq!(record.value, json!(values));
    }
    values[47] = -12.5;
    let frames = adapter
        .handle_param_set(Some(&json!({
            "protocol": "hammer", "parameterId": 0x860, "systemId": 1, "componentId": 1,
            "value": values, "requestId": "motor-origins"
        })))
        .unwrap();
    assert_eq!(frames.len(), 1);
    let pending = request(&frames[0]);
    let bytes = values
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect::<Vec<_>>();
    assert_eq!(pending.length, 192);
    assert_eq!(&pending.data[..192], bytes.as_slice());
    let output = receive(&mut adapter, answer(&pending, 6, 48, 0, &bytes, 0x860, 2));
    assert!(output.protocol_events.iter().any(|event| matches!(event,
        ProtocolEvent::MavlinkParameter(record) if record.parameter_id == Some(0x860) && record.value == json!(values))));
    assert!(output.protocol_events.iter().any(|event| matches!(event,
        ProtocolEvent::MavlinkParameterActivity(activity) if activity.state == "saved")));
}

#[test]
fn generated_request_matches_independent_mavlink2_vector_and_zero_tail_truncation() {
    let request = Request {
        request_id: 0x01020304,
        target_system: 1,
        target_component: 1,
        field: FromPrimitive::from_u8(1).unwrap(),
        ..Default::default()
    };
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: 255,
            component_id: 190,
            sequence: 7,
        },
        &dialect::MavMessage::HAMMER_PARAM_REQUEST(request),
    );
    let expected = [
        0xfd, 0x0e, 0, 0, 7, 0xff, 0xbe, 0x40, 0x0d, 3, 4, 3, 2, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1,
        0x38, 0x8f,
    ];
    assert_eq!(&raw.as_slice()[..expected.len()], &expected);
}

#[test]
fn full_download_uses_stable_ids_and_assembles_utf8_before_decoding() {
    let definitions = [
        one(),
        Definition {
            id: 901,
            name: "system.serial".into(),
            kind: 5,
            count: 1,
            bytes: u64::MAX.to_le_bytes().to_vec(),
        },
        Definition {
            id: 77,
            name: "control.rate.ki".into(),
            kind: 6,
            count: 3,
            bytes: [1f32, 2., 3.]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect(),
        },
    ];
    let (adapter, records) = fetch(&definitions);
    assert!(!adapter.parameters.hammer.busy());
    let latest = records
        .iter()
        .rev()
        .find(|record| record.parameter_id == Some(901))
        .unwrap();
    assert_eq!(latest.value, json!(u64::MAX.to_string()));
    assert_eq!(
        latest.metadata.as_ref().unwrap()["description"],
        format!("{}中文说明", "a".repeat(223))
    );
    assert!(latest.metadata.as_ref().unwrap().get("min").is_none());
    assert!(latest.metadata.as_ref().unwrap().get("max").is_none());
    assert_eq!(
        adapter.parameters.hammer.records[&77].value,
        json!([1., 2., 3.])
    );
}

#[test]
fn bool_arrays_strings_bytes_and_64_bit_values_round_trip_without_precision_loss() {
    for (kind, count, value) in [
        (1, 3, json!([true, false, true])),
        (2, 1, json!(i32::MIN)),
        (3, 1, json!(u32::MAX)),
        (4, 2, json!([i64::MIN.to_string(), i64::MAX.to_string()])),
        (5, 1, json!(u64::MAX.to_string())),
        (6, 3, json!([0., 0.5, -1.])),
        (7, 3, json!([0, 127, 255])),
        (8, 16, json!("中文")),
    ] {
        let size = count * values::width(kind).unwrap() as u16;
        let bytes = values::encode(kind, count, size, &value).unwrap();
        assert_eq!(values::decode(kind, count, size, &bytes).unwrap(), value);
    }
    assert!(values::encode(1, 1, 1, &json!(2)).is_err());
    assert!(values::encode(5, 1, 8, &json!(18446744073709551615u64)).is_err());
    assert!(values::encode(8, 3, 3, &json!("中文")).is_err());
    assert!(values::encode(3, 1, 4, &json!(-1)).is_err());
    assert!(values::encode(7, 225, 225, &json!([])).is_err());
}

#[test]
fn profile_negative_zero_survives_json_ipc_as_a_float32() {
    let bytes = values::encode(6, 2, 8, &json!(["-0", 0])).unwrap();
    assert_eq!(&bytes[..4], &(-0.0_f32).to_le_bytes());
    assert_eq!(&bytes[4..], &0.0_f32.to_le_bytes());
    assert!(values::encode(6, 1, 4, &json!("not a float")).is_err());
    assert!(values::encode(3, 1, 4, &json!("-0")).is_err());
}

#[test]
fn timeout_and_busy_retry_identical_requests_and_keep_one_outstanding() {
    let (mut adapter, _) = fetch(&[one()]);
    let payload = json!({ "protocol": "hammer", "parameterId": 42, "systemId": 1, "componentId": 1, "value": 3., "requestId": "write-a" });
    let frames = adapter.handle_param_set(Some(&payload)).unwrap();
    assert!(adapter.handle_param_set(Some(&payload)).is_err());
    let pending = request(&frames[0]);
    let output = receive(&mut adapter, answer(&pending, 0, 0, 8, &[], 0, 0));
    assert!(output.pending_tx.is_empty());
    let output = adapter.on_idle(now_millis() + 2001);
    assert_eq!(output.pending_tx, frames);
    let output = receive(
        &mut adapter,
        answer(&pending, 6, 1, 0, &3f32.to_le_bytes(), 42, 1),
    );
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "saved" && event.request_id.as_deref() == Some("write-a"))));
}

#[test]
fn set_storage_error_updates_ram_but_never_reports_saved_and_retry_gets_a_new_id() {
    let (mut adapter, _) = fetch(&[one()]);
    let payload = json!({ "protocol": "hammer", "parameterId": 42, "systemId": 1, "componentId": 1, "value": 2., "requestId": "write-a" });
    let frames = adapter.handle_param_set(Some(&payload)).unwrap();
    let original = request(&frames[0]);
    let mut response = answer(&original, 0, 0, 6, &2f32.to_le_bytes(), 0, 0);
    response.total_size = 4;
    let output = receive(&mut adapter, response);
    assert!(output.protocol_events.iter().any(
        |event| matches!(event, ProtocolEvent::MavlinkParameter(event) if event.value == json!(2.))
    ));
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "storage-error")));
    assert!(!output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "saved")));
    let frames = adapter.handle_param_set(Some(&payload)).unwrap();
    assert_ne!(request(&frames[0]).request_id, original.request_id);
}

#[test]
fn unmatched_or_malformed_set_responses_cannot_confirm_a_write() {
    let (mut adapter, _) = fetch(&[one()]);
    let frames = adapter.handle_param_set(Some(&json!({ "protocol": "hammer", "parameterId": 42, "systemId": 1, "componentId": 1, "value": 2., "requestId": "write-a" }))).unwrap();
    let request = request(&frames[0]);
    let good = answer(&request, 6, 1, 0, &2f32.to_le_bytes(), 42, 1);
    for mutation in 0..4 {
        let mut bad = good.clone();
        match mutation {
            0 => bad.request_id = bad.request_id.wrapping_add(1),
            1 => bad.target_component ^= 1,
            2 => bad.parameter = 999,
            _ => bad.offset = 1,
        };
        assert!(receive(&mut adapter, bad).protocol_events.iter().all(|event| !matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "saved")));
        assert!(adapter.parameters.hammer.busy());
    }
    let mut bad = good;
    bad.data[0] ^= 0xff;
    let output = receive(&mut adapter, bad);
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "unconfirmed")));
}

#[test]
fn exhausted_set_timeout_is_uncertain_and_reconnect_does_not_reuse_request_ids() {
    let (mut adapter, _) = fetch(&[one()]);
    let frames = adapter.handle_param_set(Some(&json!({ "protocol": "hammer", "parameterId": 42, "systemId": 1, "componentId": 1, "value": 2., "requestId": "write-a" }))).unwrap();
    let start = now_millis();
    for delta in [2001, 4002] {
        assert_eq!(adapter.on_idle(start + delta).pending_tx, frames);
    }
    let output = adapter.on_idle(start + 6003);
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "unconfirmed")));
    let mut next = MavlinkAdapter::new();
    let next = next
        .start_parameter_refresh(Some(
            &json!({ "protocol": "hammer", "systemId": 1, "componentId": 1 }),
        ))
        .unwrap();
    assert_ne!(request(&next[0]).request_id, request(&frames[0]).request_id);
}

#[test]
fn empty_directory_and_auto_fallback_to_standard_are_explicit() {
    let mut adapter = MavlinkAdapter::new();
    let frames = adapter
        .start_parameter_refresh(Some(
            &json!({ "protocol": "hammer", "systemId": 1, "componentId": 1 }),
        ))
        .unwrap();
    let frames = receive(
        &mut adapter,
        answer(&request(&frames[0]), 0, 0, 9, &[], 0, 0),
    )
    .pending_tx;
    let output = receive(
        &mut adapter,
        answer(&request(&frames[0]), 0, 0, 1, &[], 0, 0),
    );
    assert!(!adapter.parameters.hammer.busy());
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "ready" && event.total == 0)));
    let mut adapter = MavlinkAdapter::new();
    adapter
        .start_parameter_refresh(Some(&json!({ "systemId": 1, "componentId": 1 })))
        .unwrap();
    for _ in 0..5 {
        let pending = adapter.parameters.hammer.pending.as_ref().unwrap();
        let deadline = pending.sent_at + 2001;
        let output = adapter.on_idle(deadline);
        assert_eq!(output.pending_tx.len(), 1);
        assert!(matches!(
            extract_packet(&output.pending_tx[0]).0,
            Some(Packet::Hammer(_))
        ));
    }
    let deadline = adapter.parameters.hammer.pending.as_ref().unwrap().sent_at + 2001;
    let output = adapter.on_idle(deadline);
    assert_eq!(output.pending_tx.len(), 1);
    assert!(matches!(
        super::super::codec::extract_frame(&output.pending_tx[0])
            .0
            .unwrap()
            .msg,
        MavMessage::PARAM_REQUEST_LIST(_)
    ));
}
