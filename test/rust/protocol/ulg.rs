use super::*;

fn header() -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(ULOG_MAGIC);
    bytes.push(1);
    bytes.extend_from_slice(&123_000_000u64.to_le_bytes());
    bytes
}

fn message(msg_type: char, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    bytes.push(msg_type as u8);
    bytes.extend_from_slice(payload);
    bytes
}

fn add_logged_message(msg_id: u16, multi_id: u8, name: &str) -> Vec<u8> {
    let mut payload = Vec::new();
    payload.push(multi_id);
    payload.extend_from_slice(&msg_id.to_le_bytes());
    payload.extend_from_slice(name.as_bytes());
    message('A', &payload)
}

#[test]
fn parses_basic_ulg_numeric_data() {
    let mut bytes = header();
    bytes.extend_from_slice(&message(
        'F',
        b"vehicle_local_position:uint64_t timestamp;float x;float[3] q;uint8_t _padding0[4];",
    ));
    bytes.extend_from_slice(&add_logged_message(7, 0, "vehicle_local_position"));

    let mut data_payload = Vec::new();
    data_payload.extend_from_slice(&7u16.to_le_bytes());
    data_payload.extend_from_slice(&1_000_000u64.to_le_bytes());
    data_payload.extend_from_slice(&12.5f32.to_le_bytes());
    data_payload.extend_from_slice(&1.0f32.to_le_bytes());
    data_payload.extend_from_slice(&2.0f32.to_le_bytes());
    data_payload.extend_from_slice(&3.0f32.to_le_bytes());
    data_payload.extend_from_slice(&[0, 0, 0, 0]);
    bytes.extend_from_slice(&message('D', &data_payload));

    let mut adapter = UlgAdapter::new();
    let output = adapter.on_rx(&bytes, 0);
    assert!(output.new_channels.iter().any(|channel| {
        channel.channel_key == "vehicle_local_position.x"
            && channel.source_message_name.as_deref() == Some("vehicle_local_position")
            && channel.source_field_key.as_deref() == Some("x")
            && channel.display_name == "x"
    }));
    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "vehicle_local_position.q.3"));

    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Complete);
    assert!(output.channel_samples.iter().any(|sample| {
        sample.channel_key == "vehicle_local_position.x"
            && sample.timestamp_ms == 1000.0
            && (sample.value - 12.5).abs() < f64::EPSILON
    }));
    assert!(output.channel_samples.iter().any(|sample| {
        sample.channel_key == "vehicle_local_position.timestamp"
            && (sample.value - 1.0).abs() < f64::EPSILON
    }));
}

#[test]
fn reports_the_number_of_data_records_for_each_message_instance() {
    let mut bytes = header();
    bytes.extend(message('F', b"sensor:uint64_t timestamp;float value;"));
    bytes.extend(add_logged_message(1, 0, "sensor"));
    bytes.extend(add_logged_message(2, 1, "sensor"));
    for (id, time) in [(1u16, 1_000_001u64), (2, 1_000_002), (1, 1_000_003)] {
        let mut data = id.to_le_bytes().to_vec();
        data.extend(time.to_le_bytes());
        data.extend(1.0f32.to_le_bytes());
        bytes.extend(message('D', &data));
    }
    let mut adapter = UlgAdapter::new();
    let output = adapter.on_rx(&bytes, 0);
    let times = output
        .channel_samples
        .iter()
        .filter(|sample| sample.channel_key == "sensor.value")
        .map(|sample| sample.timestamp_ms)
        .collect::<Vec<_>>();
    assert_eq!(times, vec![1000.001, 1000.003]);
    let closed = adapter.on_input_closed().unwrap();
    let count = |key: &str| {
        closed
            .output
            .decoded_messages
            .iter()
            .find(|message| message.message_key == key)
            .unwrap()
            .meta
            .as_ref()
            .unwrap()["recordCount"]
            .as_u64()
    };
    assert_eq!(count("sensor"), Some(2));
    assert_eq!(count("sensor#1"), Some(1));
}

#[test]
fn history_reads_original_records_with_their_subscription_and_format_versions() {
    use crate::session::types::SessionMessageQueryRequest;
    let mut bytes = header();
    bytes.extend(message('F', b"sensor:uint64_t timestamp;float value;"));
    bytes.extend(add_logged_message(1, 0, "sensor"));
    let data = |time: u64, value: &[u8]| {
        let mut payload = 1u16.to_le_bytes().to_vec();
        payload.extend(time.to_le_bytes());
        payload.extend(value);
        message('D', &payload)
    };
    bytes.extend(data(1_000_001, &1.25f32.to_le_bytes()));
    bytes.extend(data(1_000_001, &2.5f32.to_le_bytes()));
    bytes.extend(message('F', b"sensor:uint64_t timestamp;int32_t value;"));
    bytes.extend(data(1_000_003, &(-17i32).to_le_bytes()));
    bytes.extend(message('R', &1u16.to_le_bytes()));
    bytes.extend(add_logged_message(1, 1, "sensor"));
    bytes.extend(data(1_000_004, &42i32.to_le_bytes()));
    let path = std::env::temp_dir().join(format!("uav-ulg-history-{}.ulg", std::process::id()));
    std::fs::write(&path, &bytes).unwrap();
    let mut parser = UlgAdapter::new();
    parser.set_source_path(path.clone());
    for chunk in bytes.chunks(7) {
        parser.on_rx(chunk, 0);
    }
    parser.on_input_closed().unwrap();
    let mut request = SessionMessageQueryRequest {
        session_id: "log".into(),
        generation: 1,
        message_key: "sensor".into(),
        record_index: Some(0),
        timestamp_us: None,
    };
    for (index, value) in [1.25, 2.5, -17.0].into_iter().enumerate() {
        request.record_index = Some(index as u64);
        let result = parser.query_message(&request).unwrap();
        assert_eq!(result.message.session_id, "log");
        assert_eq!(result.record_count, 3);
        assert_eq!(result.first_timestamp_us, 1_000_001);
        assert_eq!(result.last_timestamp_us, 1_000_003);
        assert!(result.message.fields.iter().any(|field| matches!(field, DecodedField::Number { key, value: actual, .. } if key == "sensor.value" && *actual == value)));
    }
    request.record_index = None;
    request.timestamp_us = Some(1_000_002);
    assert_eq!(parser.query_message(&request).unwrap().record_index, 1);
    request.message_key = "sensor#1".into();
    assert_eq!(parser.query_message(&request).unwrap().record_count, 1);
    std::fs::remove_file(&path).unwrap();
    assert!(parser
        .query_message(&request)
        .unwrap_err()
        .contains("Cannot read source log"));
}

#[test]
fn derives_flight_overview_attitude_angles() {
    let half_angle = std::f64::consts::FRAC_PI_4;
    let mut fields = vec![
        ParsedNumericField {
            local_key: "q.1".into(),
            value: half_angle.cos(),
            unit: None,
            timestamp_us: None,
        },
        ParsedNumericField {
            local_key: "q.2".into(),
            value: half_angle.sin(),
            unit: None,
            timestamp_us: None,
        },
        ParsedNumericField {
            local_key: "q.3".into(),
            value: 0.0,
            unit: None,
            timestamp_us: None,
        },
        ParsedNumericField {
            local_key: "q.4".into(),
            value: 0.0,
            unit: None,
            timestamp_us: None,
        },
    ];

    append_flight_overview_fields("vehicle_attitude", &mut fields);

    let roll = fields
        .iter()
        .find(|field| field.local_key == "roll_deg")
        .unwrap();
    assert!((roll.value - 90.0).abs() < 1e-9);
    assert_eq!(roll.unit, Some("deg"));
}

#[test]
fn parses_data_with_omitted_trailing_padding() {
    let mut bytes = header();
    bytes.extend_from_slice(&message(
            'F',
            b"vehicle_thrust_setpoint:uint64_t timestamp;uint64_t timestamp_sample;float xyz[3];uint8_t _padding0[4];",
        ));
    bytes.extend_from_slice(&add_logged_message(9, 0, "vehicle_thrust_setpoint"));

    let mut data_payload = Vec::new();
    data_payload.extend_from_slice(&9u16.to_le_bytes());
    data_payload.extend_from_slice(&2_000_000u64.to_le_bytes());
    data_payload.extend_from_slice(&1_900_000u64.to_le_bytes());
    data_payload.extend_from_slice(&0.1f32.to_le_bytes());
    data_payload.extend_from_slice(&0.2f32.to_le_bytes());
    data_payload.extend_from_slice(&0.3f32.to_le_bytes());
    bytes.extend_from_slice(&message('D', &data_payload));

    let mut adapter = UlgAdapter::new();
    let output = adapter.on_rx(&bytes, 0);
    assert!(output.logs.is_empty());
    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "vehicle_thrust_setpoint.xyz.3"));

    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Complete);
    assert!(output.channel_samples.iter().any(|sample| {
        sample.channel_key == "vehicle_thrust_setpoint.xyz.1"
            && sample.timestamp_ms == 2000.0
            && (sample.value - 0.1).abs() < 1e-6
    }));
}

#[test]
fn streams_bounded_sample_batches_while_exposing_pending_input() {
    let mut bytes = header();
    bytes.extend_from_slice(&message(
        'F',
        b"vehicle_imu:uint64_t timestamp;float ax;uint8_t _padding0[4];",
    ));
    bytes.extend_from_slice(&add_logged_message(10, 0, "vehicle_imu"));

    for index in 0..1700u64 {
        let mut data_payload = Vec::new();
        data_payload.extend_from_slice(&10u16.to_le_bytes());
        data_payload.extend_from_slice(&(1_000_000 + index * 1000).to_le_bytes());
        data_payload.extend_from_slice(&(index as f32).to_le_bytes());
        bytes.extend_from_slice(&message('D', &data_payload));
    }

    let mut adapter = UlgAdapter::new();
    let first = adapter.on_rx(&bytes, 0);
    assert!(!first.new_channels.is_empty());
    assert!(adapter.has_pending_input());

    let second = adapter.on_rx(&[], 0);
    assert!(!second.channel_samples.is_empty());
    assert!(adapter.has_pending_input());

    let third = adapter.on_rx(&[], 0);
    assert!(!third.channel_samples.is_empty());
    assert!(!adapter.has_pending_input());

    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Complete);
    assert!(first.channel_samples.iter().any(|sample| {
        sample.channel_key == "vehicle_imu.ax"
            && sample.timestamp_ms == 1000.0
            && sample.value == 0.0
    }));
}

#[test]
fn retains_all_samples_without_thinning() {
    let mut bytes = header();
    bytes.extend_from_slice(&message('F', b"high:uint64_t timestamp;float value;"));
    bytes.extend_from_slice(&message('F', b"low:uint64_t timestamp;float value;"));
    bytes.extend_from_slice(&add_logged_message(11, 0, "high"));
    bytes.extend_from_slice(&add_logged_message(12, 0, "low"));

    for index in 0..10_050u64 {
        let mut data_payload = Vec::new();
        data_payload.extend_from_slice(&11u16.to_le_bytes());
        data_payload.extend_from_slice(&(1_000_000 + index * 1000).to_le_bytes());
        data_payload.extend_from_slice(&(index as f32).to_le_bytes());
        bytes.extend_from_slice(&message('D', &data_payload));
    }

    for index in 0..3u64 {
        let mut data_payload = Vec::new();
        data_payload.extend_from_slice(&12u16.to_le_bytes());
        data_payload.extend_from_slice(&(2_000_000 + index * 1000).to_le_bytes());
        data_payload.extend_from_slice(&(index as f32).to_le_bytes());
        bytes.extend_from_slice(&message('D', &data_payload));
    }

    let mut adapter = UlgAdapter::new();
    let mut samples = adapter.on_rx(&bytes, 0).channel_samples;
    while adapter.has_pending_input() {
        samples.extend(adapter.on_rx(&[], 0).channel_samples);
    }
    let memory = adapter.retained_memory_bytes();
    let close = adapter.on_input_closed().unwrap();
    assert!(close.output.channel_samples.is_empty());
    assert!(
        memory < 1_000_000,
        "Parser must not retain the complete sample history"
    );
    let high_count = samples
        .iter()
        .filter(|sample| sample.channel_key == "high.value")
        .count();
    let low_count = samples
        .iter()
        .filter(|sample| sample.channel_key == "low.value")
        .count();

    assert_eq!(high_count, 10_050);
    assert_eq!(low_count, 3);
}

#[test]
fn rejects_bad_magic() {
    let mut adapter = UlgAdapter::new();
    let output = adapter.on_rx(b"not-a-valid-ulg-header", 0);
    assert!(output
        .logs
        .iter()
        .any(|entry| entry.message.contains("ULG header rejected")));
    assert!(adapter.on_input_closed().is_err());
}

#[test]
fn parses_array_suffix_on_type_or_name() {
    let type_array = parse_field_def("float[3] xyz").unwrap();
    assert_eq!(type_array.type_name, "float");
    assert_eq!(type_array.name, "xyz");
    assert_eq!(type_array.array_len, 3);

    let name_array = parse_field_def("uint8_t _padding0[4]").unwrap();
    assert_eq!(name_array.type_name, "uint8_t");
    assert_eq!(name_array.name, "_padding0");
    assert_eq!(name_array.array_len, 4);

    assert!(parse_field_def("uint8_t[3] bad[4]").is_none());
}
