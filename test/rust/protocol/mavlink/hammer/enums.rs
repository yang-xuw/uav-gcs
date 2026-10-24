use super::*;

fn rc_device() -> Device {
    Device::new(
        vec![
            json!({"id":0x700,"name":"control.rc_map.rc_channels","type":3,"count":7,"value_size":28,"offset":0,
            "unit":"","description":"RC channels","default":[1,2,3,4,5,6,7],"minimum":[1,1,1,1,1,1,1],"maximum":[16,16,16,16,16,16,16]}),
            json!({"id":0x702,"name":"control.rc_map.mode_map","type":3,"count":6,"value_size":24,"offset":28,
            "unit":"","description":"Six ascending switch bins","default":[0,1,2,3,4,5],"minimum":[0,0,0,0,0,0],"maximum":[5,5,5,5,5,5],
            "enum":{"0":"Rate","1":"Attitude","2":"Altitude","3":"Position","4":"Onboard","5":"Offboard"}}),
        ],
        [1u32, 2, 3, 4, 5, 6, 7, 0, 1, 2, 3, 4, 5]
            .into_iter()
            .flat_map(u32::to_le_bytes)
            .collect(),
    )
}

#[test]
fn six_element_mode_map_reads_with_shared_enum_and_sets_the_whole_array() {
    let mut device = rc_device();
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    assert_eq!(adapter.parameters.hammer.records.len(), 2);
    assert_eq!(
        adapter.parameters.hammer.records[&0x700].value,
        json!([1, 2, 3, 4, 5, 6, 7])
    );
    let record = &adapter.parameters.hammer.records[&0x702];
    assert_eq!(record.value, json!([0, 1, 2, 3, 4, 5]));
    assert_eq!(record.element_count, Some(6));
    assert_eq!(record.value_size, Some(24));
    let metadata = record.metadata.as_ref().unwrap();
    assert_eq!(metadata["values"][3], json!({"value":3,"label":"Position"}));
    assert_eq!(metadata["values"].as_array().unwrap().len(), 6);
    assert!(metadata.get("enumError").is_none());
    let frames = start(&mut adapter);
    let warm = finish(&mut adapter, &mut device, frames);
    assert!(warm.iter().all(|request| request.operation as u8 != 4));
    assert_eq!(
        adapter.parameters.hammer.records[&0x702]
            .metadata
            .as_ref()
            .unwrap()["values"][5]["label"],
        "Offboard"
    );
    let values = [5u32, 4, 3, 2, 1, 0];
    let frames = adapter
        .handle_param_set(Some(
            &json!({"protocol":"hammer","systemId":1,"componentId":1,
        "parameterId":0x702,"requestId":"rc-mode-map","value":values}),
        ))
        .unwrap();
    assert_eq!(frames.len(), 1);
    let request = request(&frames[0]);
    let bytes = values
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .collect::<Vec<_>>();
    assert_eq!(request.mavtype as u8, 3);
    assert_eq!(request.length, 24);
    assert_eq!(&request.data[..24], bytes.as_slice());
    let output = receive(&mut adapter, answer(&request, 3, 6, 0, &bytes, 0x702, 2));
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "saved")));
    assert_eq!(
        adapter.parameters.hammer.records[&0x702].value,
        json!(values)
    );
}

#[test]
fn array_enum_uint64_options_and_elements_keep_their_exact_values() {
    let mut device = Device::new(
        vec![
            json!({"id":7,"name":"array.enum64","type":5,"count":2,"value_size":16,"offset":0,
        "unit":"","description":"","default":["0","18446744073709551615"],"enum":{"0":"Disabled","18446744073709551615":"Maximum"}}),
        ],
        [0u64, u64::MAX]
            .into_iter()
            .flat_map(u64::to_le_bytes)
            .collect(),
    );
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    let record = &adapter.parameters.hammer.records[&7];
    assert_eq!(record.value, json!(["0", "18446744073709551615"]));
    assert_eq!(
        record.metadata.as_ref().unwrap()["values"][1]["value"],
        "18446744073709551615"
    );
    let frames = adapter
        .handle_param_set(Some(
            &json!({"protocol":"hammer","systemId":1,"componentId":1,"parameterId":7,
        "requestId":"enum64-array","value":["18446744073709551615","0"]}),
        ))
        .unwrap();
    let request = request(&frames[0]);
    assert_eq!(request.length, 16);
    assert_eq!(
        &request.data[..16],
        [u64::MAX, 0]
            .into_iter()
            .flat_map(u64::to_le_bytes)
            .collect::<Vec<_>>()
            .as_slice()
    );
}

#[test]
fn malformed_optional_enums_leave_values_readable_and_report_a_local_diagnostic() {
    for invalid in [
        json!(["Rate"]),
        json!({"bad":"Rate"}),
        json!({"0":123}),
        json!({"4294967296":"Too large"}),
    ] {
        let mut device = rc_device();
        device.update_metadata(|json| json["parameters"][1]["enum"] = invalid);
        let mut adapter = MavlinkAdapter::new();
        let frames = start(&mut adapter);
        finish(&mut adapter, &mut device, frames);
        assert_eq!(adapter.parameters.hammer.records.len(), 2);
        let record = &adapter.parameters.hammer.records[&0x702];
        assert_eq!(record.value, json!([0, 1, 2, 3, 4, 5]));
        assert!(record.read_error.is_none());
        let metadata = record.metadata.as_ref().unwrap();
        assert!(metadata.get("values").is_none());
        assert!(metadata["enumError"]
            .as_str()
            .unwrap()
            .contains("control.rc_map.mode_map"));
        assert_eq!(metadata["max"], json!([5, 5, 5, 5, 5, 5]));
    }
}
