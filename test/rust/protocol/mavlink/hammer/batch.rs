use super::*;
use crate::protocol::mavlink::codec::{extract_packet, Packet};
use std::collections::VecDeque;

struct Firmware {
    fields: Vec<(u16, &'static str, u32)>,
    sets: Vec<u16>,
    storage_failure: Option<u16>,
    tamper_readback: bool,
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
