use super::*;
use crate::protocol::mavlink::codec::{extract_packet, Packet};
use std::collections::VecDeque;

struct Firmware {
    fields: Vec<(u16, &'static str, u32)>,
    sets: Vec<u16>,
    storage_failure: Option<u16>,
    tamper_readback: bool,
    float_array: Option<Vec<u8>>,
}
impl Firmware {
    fn new() -> Self {
        Self {
            fields: vec![
                (0x304, "actuator.timeout_ms", 50),
                (0x640, "motor.output[0].port", 0),
                (0x320, "motor.count", 0),
            ],
            sets: vec![],
            storage_failure: None,
            tamper_readback: false,
            float_array: None,
        }
    }
    fn request(frame: &[u8]) -> Request {
        let (Some(Packet::Hammer(frame)), _) = extract_packet(frame) else {
            panic!("Expected private parameter frame")
        };
        let dialect::MavMessage::HAMMER_PARAM_REQUEST(request) = frame.msg else {
            panic!("Expected request")
        };
        request
    }
    fn reply(&mut self, frame: &[u8]) -> Response {
        let request = Self::request(frame);
        let operation = request.operation as u8;
        let mut response = Response {
            request_id: request.request_id,
            offset: request.offset,
            operation: request.operation,
            field: request.field,
            target_system: HOST_SYSTEM,
            target_component: HOST_COMPONENT,
            param_count: self.fields.len() as u16,
            ..Default::default()
        };
        if operation == 3 {
            if self.tamper_readback && !self.sets.is_empty() {
                self.fields[0].2 += 1;
                self.tamper_readback = false;
            }
            response.result = FromPrimitive::from_u8(9).unwrap();
            return response;
        }
        let index = if operation == 0 {
            request.parameter as usize
        } else {
            self.fields
                .iter()
                .position(|(id, _, _)| *id == request.parameter)
                .unwrap()
        };
        let (id, name, value) = &mut self.fields[index];
        response.parameter = *id;
        if let Some(array) = self.float_array.as_mut().filter(|_| index == 0) {
            response.mavtype = FromPrimitive::from_u8(6).unwrap();
            response.element_count = 3;
            response.value_size = 12;
            let bytes = if operation == 2 {
                self.sets.push(*id);
                *array = request.data[..12].to_vec();
                if self.storage_failure == Some(*id) {
                    response.result = FromPrimitive::from_u8(6).unwrap();
                }
                array.clone()
            } else {
                match request.field as u8 {
                    0 => array.clone(),
                    1 => name.as_bytes().to_vec(),
                    4 => vec![0; 12],
                    2 | 3 => vec![],
                    _ => {
                        response.result = FromPrimitive::from_u8(10).unwrap();
                        vec![]
                    }
                }
            };
            response.total_size = bytes.len() as u32;
            response.length = bytes.len() as u8;
            response.data[..bytes.len()].copy_from_slice(&bytes);
            return response;
        }
        response.mavtype = FromPrimitive::from_u8(3).unwrap();
        response.element_count = 1;
        response.value_size = 4;
        let bytes = if operation == 2 {
            self.sets.push(*id);
            *value = u32::from_le_bytes(request.data[..4].try_into().unwrap());
            if self.storage_failure == Some(*id) {
                response.result = FromPrimitive::from_u8(6).unwrap();
            }
            request.data[..4].to_vec()
        } else {
            match request.field as u8 {
                1 => name.as_bytes().to_vec(),
                0 => value.to_le_bytes().to_vec(),
                4 => 0u32.to_le_bytes().to_vec(),
                2 | 3 => vec![],
                _ => {
                    response.result = FromPrimitive::from_u8(10).unwrap();
                    vec![]
                }
            }
        };
        response.total_size = bytes.len() as u32;
        response.length = bytes.len() as u8;
        response.data[..bytes.len()].copy_from_slice(&bytes);
        response
    }
}
fn deliver(adapter: &mut MavlinkAdapter, response: Response) -> ProtocolOutput {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: 1,
            component_id: 1,
            sequence: 0,
        },
        &dialect::MavMessage::HAMMER_PARAM_RESPONSE(response),
    );
    adapter.on_rx(
        &raw.as_slice()[..12 + raw.payload_length() as usize],
        now_millis(),
    )
}
fn status(output: &ProtocolOutput) -> Option<&ParameterBatchEvent> {
    output.protocol_events.iter().rev().find_map(|event| {
        if let ProtocolEvent::MavlinkParameterBatch(event) = event {
            Some(event)
        } else {
            None
        }
    })
}
fn setup() -> (MavlinkAdapter, Firmware, Value) {
    let firmware = Firmware::new();
    let mut adapter = MavlinkAdapter::new();
    adapter.parameters.hammer.target = (1, 1);
    for (index, (id, name, value)) in firmware.fields.iter().enumerate() {
        adapter.parameters.hammer.records.insert(
            *id,
            MavlinkParameterValueEvent {
                name: name.to_string(),
                value: json!(value),
                param_type: "HAMMER_PARAM_TYPE_3".into(),
                parameter_id: Some(*id),
                element_count: Some(1),
                value_size: Some(4),
                protocol: Some("hammer".into()),
                param_count: 3,
                param_index: index as u16,
                metadata: Some(json!({ "unit": "", "description": "", "defaultValue": 0 })),
                system_id: 1,
                component_id: 1,
                ..Default::default()
            },
        );
    }
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (false, now_millis()));
    let request = json!({ "batchId": "save-1", "systemId": 1, "componentId": 1,
        "baseline": firmware.fields.iter().map(|(id,_,value)| json!({ "parameterId": id, "value": value })).collect::<Vec<_>>(),
        "writes": [{"parameterId":0x320,"value":1},{"parameterId":0x640,"value":1},{"parameterId":0x304,"value":60}] });
    (adapter, firmware, request)
}
fn finish(
    adapter: &mut MavlinkAdapter,
    firmware: &mut Firmware,
    initial: Vec<Vec<u8>>,
) -> ParameterBatchEvent {
    let mut queue: VecDeque<_> = initial.into();
    let mut last = None;
    let mut turns = 0;
    while let Some(frame) = queue.pop_front() {
        assert!(queue.is_empty(), "More than one outstanding request");
        turns += 1;
        assert!(turns < 250);
        let response = firmware.reply(&frame);
        let output = deliver(adapter, response);
        if let Some(event) = status(&output) {
            last = Some(event.clone());
        }
        queue.extend(output.pending_tx);
    }
    last.expect("Expected batch status")
}
fn reach_write(
    adapter: &mut MavlinkAdapter,
    firmware: &mut Firmware,
    initial: Vec<Vec<u8>>,
) -> Vec<u8> {
    let mut queue: VecDeque<_> = initial.into();
    while let Some(frame) = queue.pop_front() {
        if Firmware::request(&frame).operation as u8 == 2 {
            return frame;
        }
        queue.extend(deliver(adapter, firmware.reply(&frame)).pending_tx);
    }
    panic!("No SET request");
}
#[test]
fn baseline_and_readback_distinguish_float32_zero_signs() {
    let (mut adapter, _, _) = setup();
    let client = &mut adapter.parameters.hammer;
    let id = 0x304;
    let record = client.records.get_mut(&id).unwrap();
    record.param_type = "HAMMER_PARAM_TYPE_6".into();
    record.value = json!(0.0);
    let expected = Expected::prepare(
        client,
        &Entry {
            parameter_id: id,
            value: json!("-0"),
        },
    )
    .unwrap();
    assert!(!expected.agrees(client, &expected.bytes));
    client.records.get_mut(&id).unwrap().value = json!(-0.0);
    assert!(expected.agrees(client, &expected.bytes));
}

#[test]
fn checks_baseline_then_saves_in_order_and_verifies_every_value() {
    let (mut adapter, mut firmware, request) = setup();
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    assert!(adapter.start_parameter_refresh(None).is_err());
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(firmware.sets, vec![0x304, 0x640, 0x320]);
    assert_eq!(done.state, "complete");
    assert!(done.items.iter().all(|item| item.state == "verified"));
    assert!(!adapter.parameters.busy());
}
#[test]
fn fresh_snapshot_conflicts_stop_before_the_first_write() {
    let (mut adapter, mut firmware, request) = setup();
    firmware.fields[0].2 = 70;
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "failed");
    assert!(done.message.unwrap().contains("changed"));
    assert!(firmware.sets.is_empty());
}
#[test]
fn persistence_failure_preserves_per_item_results_and_stops_the_queue() {
    let (mut adapter, mut firmware, request) = setup();
    firmware.storage_failure = Some(0x640);
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "failed");
    assert_eq!(firmware.sets, vec![0x304, 0x640]);
    assert_eq!(
        done.items
            .iter()
            .map(|item| item.state.as_str())
            .collect::<Vec<_>>(),
        vec!["saved", "storage-error", "pending"]
    );
}
#[test]
fn readback_mismatch_is_not_reported_as_complete() {
    let (mut adapter, mut firmware, request) = setup();
    firmware.tamper_readback = true;
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "failed");
    assert_eq!(done.items[0].state, "error");
    assert_eq!(done.items[1].state, "verified");
}
#[test]
fn cancellation_waits_for_the_current_set_acknowledgement() {
    let (mut adapter, mut firmware, request) = setup();
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let write = reach_write(&mut adapter, &mut firmware, frames);
    adapter
        .cancel_parameter_batch(Some(&json!({"batchId":"save-1"})))
        .unwrap();
    let output = deliver(&mut adapter, firmware.reply(&write));
    assert!(output.pending_tx.is_empty());
    assert_eq!(status(&output).unwrap().state, "cancelled");
    assert_eq!(status(&output).unwrap().items[0].state, "saved");
    assert_eq!(firmware.sets.len(), 1);
}
#[test]
fn cancelling_preflight_does_not_validate_an_incomplete_snapshot() {
    let (mut adapter, mut firmware, request) = setup();
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    adapter
        .cancel_parameter_batch(Some(&json!({"batchId":"save-1"})))
        .unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "cancelled");
    assert!(firmware.sets.is_empty());
}
#[test]
fn lost_set_acknowledgements_retry_identically_and_remain_unconfirmed_after_exhaustion() {
    let (mut adapter, mut firmware, request) = setup();
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let write = reach_write(&mut adapter, &mut firmware, frames);
    let start = now_millis();
    for attempt in 1..=3 {
        let now = start + attempt * 2100;
        adapter.parameters.heartbeats.insert((1, 1), (false, now));
        let output = adapter.on_idle(now);
        if attempt < 3 {
            assert_eq!(output.pending_tx, vec![write.clone()]);
        } else {
            let done = status(&output).unwrap();
            assert_eq!(done.state, "failed");
            assert_eq!(done.items[0].state, "unconfirmed");
            assert!(output.pending_tx.is_empty());
        }
    }
}
#[test]
fn armed_or_stale_devices_cannot_start_and_arming_stops_further_writes() {
    let (mut adapter, mut firmware, request) = setup();
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (true, now_millis()));
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (false, now_millis().saturating_sub(4000)));
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (false, now_millis()));
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let write = reach_write(&mut adapter, &mut firmware, frames);
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (true, now_millis()));
    let output = deliver(&mut adapter, firmware.reply(&write));
    assert_eq!(status(&output).unwrap().items[0].state, "saved");
    assert_eq!(status(&output).unwrap().state, "failed");
    assert!(output.pending_tx.is_empty());
}

fn setup_tuning() -> (MavlinkAdapter, Firmware, Value) {
    let (mut adapter, mut firmware, mut request) = setup();
    firmware.fields[0].1 = "control.pid.rate_kp";
    firmware.float_array = Some(
        [1.0f32, 2.0, 3.0]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect(),
    );
    let record = adapter.parameters.hammer.records.get_mut(&0x304).unwrap();
    record.name = "control.pid.rate_kp".into();
    record.value = json!([1.0, 2.0, 3.0]);
    record.param_type = "HAMMER_PARAM_TYPE_6".into();
    record.element_count = Some(3);
    record.value_size = Some(12);
    record.metadata =
        Some(json!({ "unit": "", "description": "", "defaultValue": [0.0, 0.0, 0.0] }));
    request["baseline"][0]["value"] = json!([1.0, 2.0, 3.0]);
    request["writes"] = json!([{ "parameterId": 0x304, "value": [1.5, 2.0, 3.0] }]);
    request["purpose"] = json!("tuning");
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (true, now_millis()));
    (adapter, firmware, request)
}

#[test]
fn tuning_can_save_and_verify_full_gain_arrays_while_armed() {
    let (mut adapter, mut firmware, request) = setup_tuning();
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "complete");
    assert_eq!(done.items[0].state, "verified");
    assert_eq!(firmware.sets, vec![0x304]);
    assert_eq!(
        firmware.float_array.unwrap(),
        [1.5f32, 2.0, 3.0]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect::<Vec<_>>()
    );
}

#[test]
fn tuning_rejects_non_runtime_settings_and_unknown_purposes() {
    for name in [
        "motor.output[0].position",
        "control.attitude.takeover_branch",
        "control.trajectory.circle_radius",
        "control.pid.unknown",
    ] {
        let (mut adapter, _, request) = setup_tuning();
        adapter
            .parameters
            .heartbeats
            .insert((1, 1), (false, now_millis()));
        adapter
            .parameters
            .hammer
            .records
            .get_mut(&0x304)
            .unwrap()
            .name = name.into();
        assert!(
            adapter.start_parameter_batch(Some(&request)).is_err(),
            "{name}"
        );
    }
    let (mut adapter, _, mut request) = setup();
    request["purpose"] = json!("allowAnything");
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
}

#[test]
fn tuning_rejects_mixed_actuator_writes_and_incompatible_gain_shapes() {
    let (mut adapter, _, mut request) = setup_tuning();
    request["writes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"parameterId":0x640,"value":1}));
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
    let (mut adapter, _, mut request) = setup_tuning();
    let record = adapter.parameters.hammer.records.get_mut(&0x304).unwrap();
    record.element_count = Some(1);
    record.value_size = Some(4);
    record.value = json!(1.0);
    request["baseline"][0]["value"] = json!(1.0);
    request["writes"][0]["value"] = json!(2.0);
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
}

#[test]
fn tuning_still_stops_on_stale_heartbeats_conflicts_and_storage_failures() {
    let (mut adapter, mut firmware, request) = setup_tuning();
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (true, now_millis().saturating_sub(4000)));
    assert!(adapter.start_parameter_batch(Some(&request)).is_err());
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (true, now_millis()));
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let _write = reach_write(&mut adapter, &mut firmware, frames);
    let output = adapter.on_idle(now_millis() + 4000);
    assert_eq!(status(&output).unwrap().items[0].state, "unconfirmed");
    assert!(output.pending_tx.is_empty());

    let (mut adapter, mut firmware, request) = setup_tuning();
    firmware.float_array = Some(
        [9.0f32, 2.0, 3.0]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect(),
    );
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    assert_eq!(finish(&mut adapter, &mut firmware, frames).state, "failed");
    assert!(firmware.sets.is_empty());

    let (mut adapter, mut firmware, request) = setup_tuning();
    firmware.storage_failure = Some(0x304);
    let frames = adapter.start_parameter_batch(Some(&request)).unwrap();
    let done = finish(&mut adapter, &mut firmware, frames);
    assert_eq!(done.state, "failed");
    assert_eq!(done.items[0].state, "storage-error");
}
