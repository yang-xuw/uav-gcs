use super::*;
use crate::protocol::ChannelSamples;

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
    assert!(output.channel_samples.samples().iter().any(|sample| {
        sample.channel_key == "vehicle_local_position.x"
            && sample.timestamp_ms == 1000.0
            && (sample.value - 12.5).abs() < f64::EPSILON
    }));
    assert!(output.channel_samples.samples().iter().any(|sample| {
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
        .samples()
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
    assert!(output.channel_samples.samples().iter().any(|sample| {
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
    assert!(first.channel_samples.samples().iter().any(|sample| {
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
        samples.append(adapter.on_rx(&[], 0).channel_samples);
    }
    let memory = adapter.retained_memory_bytes();
    let close = adapter.on_input_closed().unwrap();
    assert!(close.output.channel_samples.is_empty());
    assert!(
        memory < 1_000_000,
        "Parser must not retain the complete sample history"
    );
    let high_count = samples.pairs("high.value").len();
    let low_count = samples.pairs("low.value").len();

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

fn format_def(text: &str) -> (String, UlgFormatDef) {
    let (name, fields) = text.split_once(':').unwrap();
    let fields = fields
        .split(';')
        .filter(|field| !field.trim().is_empty())
        .map(|field| parse_field_def(field.trim()).unwrap())
        .collect();
    (name.to_string(), UlgFormatDef { fields })
}

/// Little-endian payload bytes for a test record.
#[derive(Default)]
struct Payload(Vec<u8>);

impl Payload {
    fn id(msg_id: u16) -> Self {
        Self(msg_id.to_le_bytes().to_vec())
    }
    fn u64(mut self, value: u64) -> Self {
        self.0.extend_from_slice(&value.to_le_bytes());
        self
    }
    fn f32s(mut self, values: &[f32]) -> Self {
        for value in values {
            self.0.extend_from_slice(&value.to_le_bytes());
        }
        self
    }
    fn bytes(mut self, values: &[u8]) -> Self {
        self.0.extend_from_slice(values);
        self
    }
}

#[test]
fn layout_decoding_matches_the_exact_decoder_record_for_record() {
    let formats = [
        "vec3:float x;float y;float z;",
        "vehicle_attitude:uint64_t timestamp;float[4] q;vec3[2] pair;char[3] name;int16_t s;uint8_t _padding0[3];",
        "vehicle_attitude_setpoint:uint64_t timestamp;float roll_body;float pitch_body;float yaw_body;float roll_d;",
        "sensor:uint32_t count;uint64_t timestamp_sample;uint8_t _padding0[2];float[2] value;",
        "broken:uint64_t timestamp;missing_type m;",
    ];
    let attitude = |msg_id: u16, time: u64, q: [f32; 4], tail: &[u8]| {
        Payload::id(msg_id)
            .u64(time)
            .f32s(&q)
            .f32s(&[1.0, 2.0, 3.0, -4.0, f32::NAN, 6.5])
            .bytes(b"abc")
            .bytes(tail)
            .0
    };
    let half = std::f32::consts::FRAC_1_SQRT_2;
    // (msg_id, payload); subscriptions change between records.
    let mut records = vec![
        (
            1,
            attitude(1, 1_000_000, [1.0, 0.0, 0.0, 0.0], &[0xfe, 0xff, 0, 0, 0]),
        ),
        (
            2,
            attitude(2, 1_000_500, [half, half, 0.0, 0.0], &[7, 0, 0, 0, 0]),
        ),
        // Omits the trailing padding, which the exact decoder accepts.
        (
            1,
            attitude(1, 1_001_000, [f32::NAN, 0.0, 0.0, 0.0], &[1, 0]),
        ),
        // Truncated inside `s`: both paths report the record and continue.
        (1, attitude(1, 1_001_500, [1.0, 0.0, 0.0, 0.0], &[1])),
        (
            3,
            Payload::id(3)
                .u64(1_002_000)
                .f32s(&[f32::NAN, 0.5, -0.25, 0.75])
                .0,
        ),
        (
            4,
            Payload::id(4)
                .bytes(&7u32.to_le_bytes())
                .u64(3_000_000)
                .bytes(&[0, 0])
                .f32s(&[f32::INFINITY, 9.0])
                .0,
        ),
        (5, Payload::id(5).u64(1_003_000).bytes(&[1, 2, 3]).0),
    ];
    let mut bytes = header();
    for format in formats {
        bytes.extend_from_slice(&message('F', format.as_bytes()));
    }
    let subscriptions = [
        (1, 0, "vehicle_attitude"),
        (2, 1, "vehicle_attitude"),
        (3, 0, "vehicle_attitude_setpoint"),
        (4, 0, "sensor"),
        (5, 0, "broken"),
    ];
    for (msg_id, multi_id, name) in subscriptions {
        bytes.extend_from_slice(&add_logged_message(msg_id, multi_id, name));
    }
    for (_, payload) in &records {
        bytes.extend_from_slice(&message('D', payload));
    }
    // A reused subscription ID now names another instance of the message.
    bytes.extend_from_slice(&add_logged_message(3, 2, "vehicle_attitude"));
    let resubscribed = attitude(3, 1_004_000, [0.5, 0.5, 0.5, 0.5], &[0, 0, 0, 0, 0]);
    bytes.extend_from_slice(&message('D', &resubscribed));
    records.push((3, resubscribed));
    let late = attitude(1, 1_005_000, [half, 0.0, half, 0.0], &[2, 0, 0, 0, 0]);
    bytes.extend_from_slice(&message('D', &late));
    records.push((1, late));

    let mut adapter = UlgAdapter::new();
    let mut output = ProtocolOutput::new();
    // Small reads put records in separate batches with separate sample series.
    for chunk in bytes.chunks(40) {
        output.append(adapter.on_rx(chunk, 0));
        while adapter.has_pending_input() {
            output.append(adapter.on_rx(&[], 0));
        }
    }
    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Partial);
    output.append(close.output);

    let format_map = formats
        .into_iter()
        .map(format_def)
        .collect::<HashMap<_, _>>();
    let subscription = |msg_id: u16, index: usize| {
        let (multi_id, name) = if msg_id == 3 && index >= 7 {
            (2, "vehicle_attitude")
        } else {
            let (_, multi_id, name) = subscriptions[msg_id as usize - 1];
            (multi_id, name)
        };
        UlgSubscription {
            multi_id,
            message_name: name.into(),
        }
    };
    let mut expected = ChannelSamples::default();
    let mut expected_keys = Vec::new();
    let mut expected_latest = HashMap::new();
    let mut failures = 0;
    for (index, (msg_id, payload)) in records.iter().enumerate() {
        let subscription = subscription(*msg_id, index);
        let Ok(decoded) =
            decode_data_message(&format_map, &subscription, &payload[2..], 123_000_000)
        else {
            failures += 1;
            continue;
        };
        for field in &decoded.numbers {
            let key = format!("{}.{}", decoded.message.message_key, field.local_key);
            expected.push(&key, decoded.timestamp_us as f64 / 1000.0, field.value);
            expected_keys.push(key);
        }
        expected_latest.insert(decoded.message.message_key.clone(), decoded.message.fields);
    }
    assert_eq!(failures, 2, "the truncated and unresolvable records");
    assert_eq!(
        output
            .logs
            .iter()
            .filter(|log| log.message.starts_with("Failed to parse ULG data"))
            .count(),
        2
    );

    let by_channel = |samples: &ChannelSamples| {
        let mut samples = samples
            .samples()
            .into_iter()
            .map(|sample| {
                (
                    sample.channel_key.to_string(),
                    sample.timestamp_ms.to_bits(),
                    sample.value.to_bits(),
                )
            })
            .collect::<Vec<_>>();
        samples.sort_by(|left, right| left.0.cmp(&right.0));
        samples
    };
    assert_eq!(by_channel(&output.channel_samples), by_channel(&expected));
    // roll_body is NaN, so roll falls back to roll_d.
    assert_eq!(
        output
            .channel_samples
            .pairs("vehicle_attitude_setpoint.roll_setpoint_deg"),
        vec![(1002.0, (0.75f32 as f64).to_degrees())]
    );

    let mut descriptors = output
        .new_channels
        .iter()
        .map(|channel| channel.channel_key.as_str())
        .collect::<Vec<_>>();
    descriptors.sort_unstable();
    // A field is announced even when none of its values are finite.
    expected_keys.sort_unstable();
    expected_keys.dedup();
    assert_eq!(descriptors, expected_keys);
    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "sensor.timestamp_sample"
            && channel.unit.as_deref() == Some("s")
            && channel.display_name == "timestamp_sample"));

    let latest = output
        .decoded_messages
        .iter()
        .map(|message| (message.message_key.clone(), message.fields.clone()))
        .collect::<HashMap<_, _>>();
    assert_eq!(latest.len(), expected_latest.len());
    for (key, fields) in expected_latest {
        assert_eq!(
            serde_json::to_value(&latest[&key]).unwrap(),
            serde_json::to_value(fields).unwrap(),
            "{key}"
        );
    }
    let attitude = output
        .decoded_messages
        .iter()
        .find(|message| message.message_key == "vehicle_attitude")
        .unwrap();
    assert_eq!(attitude.timestamp_ms, 1005);
    assert_eq!(attitude.meta.as_ref().unwrap()["recordCount"], 3);
}
