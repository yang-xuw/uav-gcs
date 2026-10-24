use super::*;

fn capabilities() -> Value {
    json!({"format_version":1, "ports":[
        {"id":2,"name":"Aux A","group":7,"protocols":["pwm","dshot"],"future_field":true},
        {"id":12,"name":"Servo","group":9,"protocols":["pwm"]}],
        "groups":[{"id":7,"shared_protocol":false,"shared_rate":true}, {"id":9,"shared_protocol":true,"shared_rate":false}],
        "limits":{"exclusive_ports":true,"max_dshot_channels":1},"future_extension":{}})
}

#[test]
fn capabilities_survive_cached_downloads_and_capability_only_changes_refresh_the_hash() {
    let mut device = Device::numbers(1);
    device.update_metadata(|json| json["actuator_capabilities"] = capabilities());
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    let (_, first) = finish_with_definitions(&mut adapter, &mut device, frames);
    let first = first.last().unwrap();
    let value = first.actuator_capabilities.value.as_ref().unwrap();
    assert_eq!(value.ports[0].id, 2);
    assert_eq!(value.ports[0].name, "Aux A");
    assert!(!value.groups[0].shared_protocol);
    assert!(value.groups[0].shared_rate);
    let frames = start(&mut adapter);
    let (warm, second) = finish_with_definitions(&mut adapter, &mut device, frames);
    assert!(warm.iter().all(|request| request.operation as u8 != 4));
    assert_eq!(first.metadata_hash, second[0].metadata_hash);
    device.update_metadata(|json| {
        json["actuator_capabilities"]["limits"]["max_dshot_channels"] = json!(3)
    });
    let frames = start(&mut adapter);
    let (updated, third) = finish_with_definitions(&mut adapter, &mut device, frames);
    assert!(updated.iter().any(|request| request.operation as u8 == 4));
    assert_ne!(first.metadata_hash, third[0].metadata_hash);
    assert_eq!(
        third[0]
            .actuator_capabilities
            .value
            .as_ref()
            .unwrap()
            .limits
            .max_dshot_channels,
        3
    );
}

#[test]
fn missing_unsupported_and_invalid_capabilities_do_not_break_parameter_reads() {
    let mut cases = vec![
        (Value::Null, "missing"),
        (json!({"format_version":9}), "unsupported"),
    ];
    for mutation in 0..5 {
        let mut value = capabilities();
        match mutation {
            0 => value["ports"][1]["id"] = json!(2),
            1 => value["ports"][0]["id"] = json!(0),
            2 => value["ports"][0]["group"] = json!(100),
            3 => value["groups"][0]["shared_rate"] = json!("true"),
            _ => value["limits"]["max_dshot_channels"] = json!(-1),
        }
        cases.push((value, "invalid"));
    }
    for (value, state) in cases {
        let mut device = Device::numbers(1);
        device.update_metadata(|json| json["actuator_capabilities"] = value);
        let mut adapter = MavlinkAdapter::new();
        let frames = start(&mut adapter);
        let (_, events) = finish_with_definitions(&mut adapter, &mut device, frames);
        assert_eq!(adapter.parameters.hammer.records.len(), 1);
        assert_eq!(events[0].actuator_capabilities.state, state);
        assert!(events[0].actuator_capabilities.value.is_none());
    }
}

#[test]
fn enum_map_preserves_labels_and_sets_uint32_numeric_values() {
    let mut device = Device::numbers(1);
    device.values = 150u32.to_le_bytes().to_vec();
    device.update_metadata(|json| {
        json["parameters"][0]["id"] = json!(0x302);
        json["parameters"][0]["name"] = json!("motor.dshot_rate");
        json["parameters"][0]["enum"] = json!({"600":"DShot600", "150":"DShot150"});
    });
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    let record = &adapter.parameters.hammer.records[&0x302];
    assert_eq!(
        record.metadata.as_ref().unwrap()["values"],
        json!([{"value":150,"label":"DShot150"},{"value":600,"label":"DShot600"}])
    );
    let frames = adapter.handle_param_set(Some(&json!({"protocol":"hammer","systemId":1,"componentId":1,"parameterId":0x302,"value":600,"requestId":"enum-save"}))).unwrap();
    let request = request(&frames[0]);
    assert_eq!(request.mavtype as u8, 3);
    assert_eq!(request.length, 4);
    assert_eq!(&request.data[..4], &600u32.to_le_bytes());
}

#[test]
fn uint64_enum_keys_remain_exact_decimal_strings() {
    let mut device = Device::new(
        vec![
            json!({"id":1,"name":"enum64","type":5,"count":1,"value_size":8,"offset":0,
        "unit":"","description":"","default":["18446744073709551615"],"enum":{"18446744073709551615":"Maximum"}}),
        ],
        u64::MAX.to_le_bytes().to_vec(),
    );
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    assert_eq!(
        adapter.parameters.hammer.records[&1]
            .metadata
            .as_ref()
            .unwrap()["values"][0]["value"],
        "18446744073709551615"
    );
}

#[test]
fn capability_changes_during_save_preflight_stop_before_any_set() {
    let mut device = Device::numbers(1);
    device.update_metadata(|json| json["actuator_capabilities"] = capabilities());
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    adapter
        .parameters
        .heartbeats
        .insert((1, 1), (false, now_millis()));
    let payload = json!({"batchId":"capability-change","systemId":1,"componentId":1,
        "metadataHash": adapter.parameters.hammer.definition_hash,
        "baseline":[{"parameterId":1000,"value":0}],"writes":[{"parameterId":1000,"value":1}]});
    let mut stale = payload.clone();
    stale["metadataHash"] = json!("old-definition");
    assert!(adapter.start_parameter_batch(Some(&stale)).is_err());
    let frames = adapter.start_parameter_batch(Some(&payload)).unwrap();
    device.update_metadata(|json| {
        json["actuator_capabilities"]["limits"]["max_dshot_channels"] = json!(0)
    });
    let mut queue: VecDeque<_> = frames.into();
    let mut stopped = false;
    while let Some(frame) = queue.pop_front() {
        let request = request(&frame);
        assert_ne!(request.operation as u8, 2);
        let output = receive(&mut adapter, device.reply(&request));
        stopped |= output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterBatch(event) if event.state == "failed" && event.message.as_deref().unwrap_or("").contains("capabilities changed")));
        queue.extend(output.pending_tx);
    }
    assert!(stopped);
}
