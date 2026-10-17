use super::*;

#[test]
#[ignore = "set UAV_GCS_HLOG_FILE to inspect a local log; optionally set UAV_GCS_HLOG_OUTPUT to export frontend events"]
fn inspect_local_hlog() {
    use std::io::{BufWriter, Read};
    let path = PathBuf::from(
        std::env::var_os("UAV_GCS_HLOG_FILE").expect("UAV_GCS_HLOG_FILE is required"),
    );
    let mut file = std::fs::File::open(&path).unwrap();
    let mut parser = HlogAdapter::new();
    parser.set_source_path(path);
    let mut output = ProtocolOutput::new();
    let mut buffer = [0u8; 65536];
    loop {
        let length = file.read(&mut buffer).unwrap();
        if length == 0 {
            break;
        }
        merge_hlog_output(&mut output, parser.on_rx(&buffer[..length], 0));
        while parser.has_pending_input() {
            merge_hlog_output(&mut output, parser.on_rx(&[], 0));
        }
    }
    let closed = parser.on_input_closed().unwrap();
    assert_eq!(closed.completeness, InputCompleteness::Complete);
    merge_hlog_output(&mut output, closed.output);
    println!(
        "file_bytes={} channels={} preview_samples={} parser_bytes={} source_samples={}",
        file.metadata().unwrap().len(),
        output.new_channels.len(),
        output.channel_samples.len(),
        parser.retained_memory_bytes(),
        parser
            .plot_series
            .values()
            .map(|series| series.total_sample_count)
            .sum::<u64>()
    );
    let keys = std::env::var("UAV_GCS_PLOT_CHANNELS")
        .map(|value| value.split(',').map(str::to_string).collect::<Vec<_>>())
        .unwrap_or_else(|_| vec![output.new_channels[0].channel_key.clone()]);
    let mut request = plot_query(&keys[0], None, None, 4000);
    request.channel_keys = keys;
    let clock = std::time::Instant::now();
    let query = parser.query_plot_data(&request).unwrap();
    let query_ms = clock.elapsed().as_secs_f64() * 1000.0;
    let clock = std::time::Instant::now();
    let json = serde_json::to_vec(&query).unwrap();
    println!(
        "plot_query_ms={query_ms:.3} serialize_ms={:.3} json_bytes={} series={:?}",
        clock.elapsed().as_secs_f64() * 1000.0,
        json.len(),
        query
            .series
            .iter()
            .map(|series| (
                &series.channel_key,
                series.total_sample_count,
                series.returned_sample_count,
                series.exact
            ))
            .collect::<Vec<_>>()
    );
    if let Some(path) = std::env::var_os("UAV_GCS_PLOT_PREVIEW") {
        let raw = parser
            .query_plot_data(&crate::session::types::SessionPlotQueryRequest {
                target_points_per_series: 100_000,
                ..request.clone()
            })
            .unwrap();
        serde_json::to_writer(
            std::fs::File::create(path).unwrap(),
            &serde_json::json!({ "overview": query, "raw": raw }),
        )
        .unwrap();
    }
    assert!(!query.series[0].points.is_empty());
    let span = (query.full_end_time_us - query.full_start_time_us) / 5;
    let mut query_times_ms = Vec::new();
    let mut serialization_times_ms = Vec::new();
    let mut response_bytes = 0;
    for step in 0..20 {
        let start = query.full_start_time_us + span * step / 5;
        let clock = std::time::Instant::now();
        request.start_time_us = Some(start);
        request.end_time_us = Some(start + span);
        let response = parser.query_plot_data(&request).unwrap();
        assert!(!response.series[0].points.is_empty());
        query_times_ms.push(clock.elapsed().as_secs_f64() * 1000.0);
        let clock = std::time::Instant::now();
        response_bytes += serde_json::to_vec(&response).unwrap().len();
        serialization_times_ms.push(clock.elapsed().as_secs_f64() * 1000.0);
    }
    println!(
        "pan_queries={} mean_ms={:.3} max_ms={:.3}",
        query_times_ms.len(),
        query_times_ms.iter().sum::<f64>() / query_times_ms.len() as f64,
        query_times_ms.iter().copied().fold(0.0_f64, f64::max)
    );
    println!(
        "pan_serialize_mean_ms={:.3} mean_bytes={}",
        serialization_times_ms.iter().sum::<f64>() / serialization_times_ms.len() as f64,
        response_bytes / query_times_ms.len()
    );
    let mut history_examples = Vec::new();
    let history_clock = std::time::Instant::now();
    for message in &output.decoded_messages {
        let count = parser.history.count(&message.message_key) as u64;
        if count == 0 {
            continue;
        }
        for index in [0, count / 2, count - 1] {
            let response = parser
                .query_message(&crate::session::types::SessionMessageQueryRequest {
                    session_id: "hlog-preview".into(),
                    generation: 0,
                    message_key: message.message_key.clone(),
                    record_index: Some(index),
                    timestamp_us: None,
                })
                .unwrap();
            assert_eq!(response.record_count, count);
            assert_eq!(response.record_index, index);
            history_examples.push(response);
        }
    }
    println!(
        "history_queries={} history_index_bytes={} mean_ms={:.3}",
        history_examples.len(),
        parser.history.memory_bytes(),
        history_clock.elapsed().as_secs_f64() * 1000.0 / history_examples.len() as f64
    );
    if let Some(path) = std::env::var_os("UAV_GCS_MESSAGES_PREVIEW") {
        let payload =
            serde_json::json!({ "messages": output.decoded_messages, "history": history_examples });
        serde_json::to_writer(std::fs::File::create(path).unwrap(), &payload).unwrap();
    }
    if let Some(path) = std::env::var_os("UAV_GCS_HLOG_OUTPUT") {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Events<'a> {
            descriptors: &'a [ChannelDescriptor],
            samples: &'a [ChannelSample],
            messages: &'a [DecodedMessage],
            logs: &'a [SessionLogEntry],
        }
        let writer = BufWriter::new(std::fs::File::create(path).unwrap());
        serde_json::to_writer(
            writer,
            &Events {
                descriptors: &output.new_channels,
                samples: &output.channel_samples,
                messages: &output.decoded_messages,
                logs: &output.logs,
            },
        )
        .unwrap();
    }
}

const LATEST_SCHEMA: &str = concat!(
    "format: hlog\n",
    "version: 2\n",
    "time: uint64_us\n",
    "record_header: uint16:id,uint16:length,uint32:flags,uint64:time_us\n",
    "records:\n",
    "  - id: 10\n",
    "    name: imu\n",
    "    rate_hz: 100\n",
    "    fields:\n",
    "      - acc: float[3]\n",
    "      - gyro: float[3]\n",
    "  - id: 11\n",
    "    name: state\n",
    "    rate_hz: 50\n",
    "    fields:\n",
    "      - pos: float[3]\n",
    "      - vel: float[3]\n",
    "      - acc: float[3]\n",
    "      - quat: float[4]\n",
    "      - euler: float[3]\n",
    "      - angular_vel: float[3]\n",
    "  - id: 12\n",
    "    name: control_target\n",
    "    rate_hz: 50\n",
    "    fields:\n",
    "      - desired_pos: float[3]\n",
    "      - desired_vel: float[3]\n",
    "      - desired_acc: float[3]\n",
    "      - desired_quat: float[4]\n",
    "      - desired_euler: float[3]\n",
    "      - desired_angular_vel: float[3]\n",
    "      - desired_thrust: float[3]\n",
    "      - desired_torque: float[3]\n",
    "  - id: 13\n",
    "    name: actuator\n",
    "    rate_hz: 50\n",
    "    fields:\n",
    "      - motors: float[4]\n",
    "      - servos: float[3]\n",
    "      - servo_angles: float[3]\n",
    "  - id: 14\n",
    "    name: rc\n",
    "    rate_hz: 20\n",
    "    fields:\n",
    "      - input: float[16]\n",
    "      - mode: uint8\n",
    "      - actuate_mode: uint8\n",
    "      - trajectory: uint8\n",
    "      - arm: uint8\n",
    "      - kill: uint8\n",
    "      - signal_lost: uint8\n",
    "      - link_quality: uint8\n",
);

fn make_header(version: u16, header_size: u16, record_header_size: u16) -> Vec<u8> {
    let mut header = vec![0u8; FILE_HEADER_SIZE];
    header[0..4].copy_from_slice(HLOG_MAGIC);
    header[4..6].copy_from_slice(&version.to_le_bytes());
    header[6..8].copy_from_slice(&header_size.to_le_bytes());
    header[8..16].copy_from_slice(&42u64.to_le_bytes());
    header[16..18].copy_from_slice(&record_header_size.to_le_bytes());
    header
}

fn make_valid_header() -> Vec<u8> {
    make_header(
        HLOG_FORMAT_VERSION,
        FILE_HEADER_SIZE as u16,
        RECORD_HEADER_SIZE as u16,
    )
}

fn make_record(id: u16, time_us: u64, payload: &[u8]) -> Vec<u8> {
    let mut record = Vec::with_capacity(RECORD_HEADER_SIZE + payload.len());
    record.extend_from_slice(&id.to_le_bytes());
    record.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    record.extend_from_slice(&0u32.to_le_bytes());
    record.extend_from_slice(&time_us.to_le_bytes());
    record.extend_from_slice(payload);
    record
}

fn make_schema_record(schema: &str) -> Vec<u8> {
    let mut payload = schema.as_bytes().to_vec();
    payload.push(0);
    make_record(SCHEMA_RECORD_ID, 0, &payload)
}

fn latest_schema_file() -> Vec<u8> {
    let mut data = make_valid_header();
    data.extend_from_slice(&make_schema_record(LATEST_SCHEMA));
    data
}

fn number_field(message: &DecodedMessage, key: &str) -> Option<f64> {
    message.fields.iter().find_map(|field| match field {
        DecodedField::Number {
            key: field_key,
            value,
            ..
        } if field_key == key => Some(*value),
        _ => None,
    })
}

#[test]
fn rejects_invalid_file_headers() {
    let cases = [
        (b"NOPE".as_slice(), HLOG_FORMAT_VERSION, 32, 16, "magic"),
        (b"HLOG".as_slice(), 1, 32, 16, "version"),
        (b"HLOG".as_slice(), 2, 24, 16, "header_size"),
        (b"HLOG".as_slice(), 2, 32, 8, "record_header_size"),
    ];

    for (magic, version, header_size, record_header_size, expected) in cases {
        let mut adapter = HlogAdapter::new();
        let mut header = make_header(version, header_size, record_header_size);
        header[0..4].copy_from_slice(magic);
        let output = adapter.on_rx(&header, 0);
        assert!(output
            .logs
            .iter()
            .any(|entry| entry.message.contains(expected)));
    }
}

#[test]
fn parses_v2_schema_driven_record_with_microsecond_timestamp() {
    let mut data = latest_schema_file();
    let mut imu_payload = vec![0u8; 24];
    imu_payload[0..4].copy_from_slice(&1.25f32.to_le_bytes());
    imu_payload[20..24].copy_from_slice(&(-2.5f32).to_le_bytes());
    data.extend_from_slice(&make_record(10, 1_234_567, &imu_payload));

    let mut adapter = HlogAdapter::new();
    let split = 37;
    let first = adapter.on_rx(&data[..split], 0);
    assert!(first.decoded_messages.is_empty());
    let second = adapter.on_rx(&data[split..], 0);
    assert!(second
        .decoded_messages
        .iter()
        .any(|message| message.message_key == "hlog.schema"));
    assert!(second
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "hlog.imu.acc.1"));

    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Complete);
    let imu = close
        .output
        .decoded_messages
        .iter()
        .find(|message| message.message_key == "hlog.imu")
        .expect("latest IMU record should be emitted at EOF");
    assert_eq!(imu.timestamp_ms, 1_234);
    assert_eq!(number_field(imu, "hlog.imu.acc.1"), Some(1.25));
    assert_eq!(number_field(imu, "hlog.imu.gyro.3"), Some(-2.5));
    assert!(close.output.channel_samples.iter().any(|sample| {
        sample.channel_key == "hlog.imu.acc.1"
            && sample.timestamp_ms == 1_234
            && (sample.value - 1.25).abs() < f64::EPSILON
    }));
}

#[test]
fn parses_every_supported_scalar_type_from_schema() {
    let schema = concat!(
        "format: hlog\n",
        "version: 2\n",
        "time: uint64_us\n",
        "records:\n",
        "  - id: 42\n",
        "    name: scalars\n",
        "    rate_hz: 1\n",
        "    fields:\n",
        "      - f: float\n",
        "      - u8: uint8\n",
        "      - u16: uint16\n",
        "      - u32: uint32\n",
        "      - i8: int8\n",
        "      - i16: int16\n",
        "      - i32: int32\n",
        "      - array: int16[2]\n",
    );
    let mut payload = Vec::new();
    payload.extend_from_slice(&1.5f32.to_le_bytes());
    payload.push(250);
    payload.extend_from_slice(&60_000u16.to_le_bytes());
    payload.extend_from_slice(&4_000_000_000u32.to_le_bytes());
    payload.push((-100i8) as u8);
    payload.extend_from_slice(&(-30_000i16).to_le_bytes());
    payload.extend_from_slice(&(-2_000_000_000i32).to_le_bytes());
    payload.extend_from_slice(&(-7i16).to_le_bytes());
    payload.extend_from_slice(&8i16.to_le_bytes());

    let mut data = make_valid_header();
    data.extend_from_slice(&make_schema_record(schema));
    data.extend_from_slice(&make_record(42, 8_000, &payload));

    let mut adapter = HlogAdapter::new();
    adapter.on_rx(&data, 0);
    let close = adapter.on_input_closed().unwrap();
    let message = close
        .output
        .decoded_messages
        .iter()
        .find(|message| message.message_key == "hlog.scalars")
        .unwrap();
    assert_eq!(number_field(message, "hlog.scalars.f"), Some(1.5));
    assert_eq!(number_field(message, "hlog.scalars.u8"), Some(250.0));
    assert_eq!(number_field(message, "hlog.scalars.u16"), Some(60_000.0));
    assert_eq!(
        number_field(message, "hlog.scalars.u32"),
        Some(4_000_000_000.0)
    );
    assert_eq!(number_field(message, "hlog.scalars.i8"), Some(-100.0));
    assert_eq!(number_field(message, "hlog.scalars.i16"), Some(-30_000.0));
    assert_eq!(
        number_field(message, "hlog.scalars.i32"),
        Some(-2_000_000_000.0)
    );
    assert_eq!(number_field(message, "hlog.scalars.array.1"), Some(-7.0));
    assert_eq!(number_field(message, "hlog.scalars.array.2"), Some(8.0));
    let (indexed, path) = parse_indexed_test_file(&data, "scalar-plot-query");
    for field in &message.fields {
        if let DecodedField::Number { key, value, .. } = field {
            let result = indexed
                .query_plot_data(&plot_query(key, None, None, 1000))
                .unwrap();
            assert_eq!(result.series[0].points[0].value, *value);
        }
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
fn latest_schema_defines_all_current_record_layouts() {
    let schema = parse_schema_text(LATEST_SCHEMA).unwrap();
    let expected = [
        (10, "imu", 24),
        (11, "state", 76),
        (12, "control_target", 100),
        (13, "actuator", 40),
        (14, "rc", 71),
    ];
    for (id, name, payload_size) in expected {
        let definition = schema.records.get(&id).unwrap();
        assert_eq!(definition.name, name);
        assert_eq!(definition.payload_size, payload_size);
    }
}

#[test]
fn skips_unknown_record_and_continues_with_known_record() {
    let mut data = latest_schema_file();
    data.extend_from_slice(&make_record(99, 100, &[1, 2, 3]));
    data.extend_from_slice(&make_record(10, 200, &[0; 24]));

    let mut adapter = HlogAdapter::new();
    let output = adapter.on_rx(&data, 0);
    assert!(output.logs.is_empty());
    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Complete);
    assert!(close
        .output
        .decoded_messages
        .iter()
        .any(|message| message.message_key == "hlog.imu"));
}

#[test]
fn bad_known_record_length_is_skipped_without_losing_following_records() {
    let mut data = latest_schema_file();
    data.extend_from_slice(&make_record(10, 100, &[0; 20]));
    data.extend_from_slice(&make_record(13, 200, &[0; 40]));

    let mut adapter = HlogAdapter::new();
    let output = adapter.on_rx(&data, 0);
    assert!(output
        .logs
        .iter()
        .any(|entry| entry.message.contains("schema expects 24")));
    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Partial);
    assert!(close
        .output
        .decoded_messages
        .iter()
        .any(|message| message.message_key == "hlog.actuator"));
}

#[test]
fn truncated_final_record_is_ignored_and_reported_partial() {
    let mut data = latest_schema_file();
    data.extend_from_slice(&make_record(10, 100, &[0; 24]));
    let truncated = make_record(11, 200, &[0; 76]);
    data.extend_from_slice(&truncated[..truncated.len() - 9]);

    let mut adapter = HlogAdapter::new();
    adapter.on_rx(&data, 0);
    let close = adapter.on_input_closed().unwrap();
    assert_eq!(close.completeness, InputCompleteness::Partial);
    assert!(close
        .output
        .decoded_messages
        .iter()
        .any(|message| message.message_key == "hlog.imu"));
    assert!(!close
        .output
        .decoded_messages
        .iter()
        .any(|message| message.message_key == "hlog.state"));
    assert!(close
        .output
        .logs
        .iter()
        .any(|entry| entry.message.contains("trailing record ignored")));
}

#[test]
fn drains_more_than_one_record_batch() {
    let mut data = latest_schema_file();
    for time_us in 0..(MAX_RECORDS_PER_ON_RX as u64 + 5) {
        data.extend_from_slice(&make_record(10, time_us * 1000, &[0; 24]));
    }

    let mut adapter = HlogAdapter::new();
    adapter.on_rx(&data, 0);
    assert!(adapter.has_pending_input());
    let close = adapter.on_input_closed().unwrap();
    let message = close
        .output
        .decoded_messages
        .iter()
        .find(|message| message.message_key == "hlog.imu")
        .unwrap();
    assert_eq!(
        message.meta.as_ref().unwrap()["hlogRecordCount"],
        serde_json::json!(MAX_RECORDS_PER_ON_RX as u64 + 5)
    );
}

#[test]
fn independently_decimates_high_rate_record_samples() {
    let mut data = latest_schema_file();
    for time_us in 0..(MAX_HLOG_SAMPLES_PER_CHANNEL as u64 + 3) {
        data.extend_from_slice(&make_record(10, time_us * 1000, &[0; 24]));
    }
    data.extend_from_slice(&make_record(14, 9_000_000, &[0; 71]));

    let mut adapter = HlogAdapter::new();
    for chunk in data.chunks(65536) {
        adapter.on_rx(chunk, 0);
        while adapter.has_pending_input() {
            adapter.on_rx(&[], 0);
        }
    }
    let close = adapter.on_input_closed().unwrap();
    let imu_samples = close
        .output
        .channel_samples
        .iter()
        .filter(|sample| sample.channel_key == "hlog.imu.acc.1")
        .count();
    let rc_samples = close
        .output
        .channel_samples
        .iter()
        .filter(|sample| sample.channel_key == "hlog.rc.input.1")
        .count();
    assert!(imu_samples <= MAX_HLOG_SAMPLES_PER_CHANNEL);
    assert!(imu_samples > MAX_HLOG_SAMPLES_PER_CHANNEL / 2);
    assert_eq!(rc_samples, 1);
    assert!(adapter.record_sample_strides[&10] > 1);
    assert_eq!(adapter.record_sample_strides[&14], 1);
}

fn indexed_test_file(record_count: usize, interval_us: u64) -> Vec<u8> {
    let mut data = latest_schema_file();
    for index in 0..record_count {
        let mut payload = [0u8; 24];
        let value = if index % 2 == 0 { -100.0f32 } else { 100.0f32 };
        payload[0..4].copy_from_slice(&value.to_le_bytes());
        data.extend_from_slice(&make_record(
            10,
            1_000_000 + index as u64 * interval_us,
            &payload,
        ));
    }
    data
}

fn parse_indexed_test_file(data: &[u8], name: &str) -> (HlogAdapter, PathBuf) {
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let path = std::env::temp_dir().join(format!(
        "uav-gcs-{name}-{}-{unique}.hlog",
        std::process::id()
    ));
    std::fs::write(&path, data).unwrap();

    let mut adapter = HlogAdapter::new();
    adapter.set_source_path(path.clone());
    for chunk in data.chunks(65536) {
        adapter.on_rx(chunk, 0);
        while adapter.has_pending_input() {
            adapter.on_rx(&[], 0);
        }
    }
    adapter.on_input_closed().unwrap();
    (adapter, path)
}

fn plot_query(
    channel_key: &str,
    start_time_us: Option<u64>,
    end_time_us: Option<u64>,
    target_points_per_series: usize,
) -> SessionPlotQueryRequest {
    SessionPlotQueryRequest {
        session_id: "hlog-test".into(),
        channel_keys: vec![channel_key.into()],
        start_time_us,
        end_time_us,
        target_points_per_series,
    }
}

#[test]
fn indexed_full_range_query_uses_bounded_min_max_summaries() {
    let data = indexed_test_file(60_000, 625);
    let (adapter, path) = parse_indexed_test_file(&data, "summary-query");
    let response = adapter
        .query_plot_data(&plot_query("hlog.imu.acc.1", None, None, 100))
        .unwrap();
    let series = &response.series[0];

    assert_eq!(series.total_sample_count, 60_000);
    assert!(!series.exact);
    assert!(series.returned_sample_count <= 100);
    assert!(series.points.iter().any(|point| point.value == -100.0));
    assert!(series.points.iter().any(|point| point.value == 100.0));
    std::fs::remove_file(path).unwrap();
}

#[test]
fn indexed_zoom_query_reads_every_microsecond_sample_from_source() {
    let interval_us = 625;
    let data = indexed_test_file(1_000, interval_us);
    let (adapter, path) = parse_indexed_test_file(&data, "exact-query");
    let start_time_us = 1_000_000 + 100 * interval_us;
    let end_time_us = 1_000_000 + 109 * interval_us;
    let response = adapter
        .query_plot_data(&plot_query(
            "hlog.imu.acc.1",
            Some(start_time_us),
            Some(end_time_us),
            1_000,
        ))
        .unwrap();
    let series = &response.series[0];

    assert!(series.exact);
    assert_eq!(series.visible_sample_count, 10);
    assert_eq!(series.returned_sample_count, 10);
    assert_eq!(series.points[0].timestamp_us, start_time_us);
    assert_eq!(
        series.points[1].timestamp_us - series.points[0].timestamp_us,
        interval_us
    );
    assert_eq!(series.points[9].timestamp_us, end_time_us);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn message_history_reads_all_original_frames_even_when_plot_preview_is_reduced() {
    use crate::session::types::SessionMessageQueryRequest;
    let data = indexed_test_file(12_000, 3);
    let (parser, path) = parse_indexed_test_file(&data, "message-history");
    assert!(parser.sample_buffers["hlog.imu.acc.1"].len() < 12_000);
    let mut request = SessionMessageQueryRequest {
        session_id: "s".into(),
        generation: 1,
        message_key: "hlog.imu".into(),
        record_index: Some(0),
        timestamp_us: None,
    };
    for index in [0u64, 1, 6001, 11999] {
        request.record_index = Some(index);
        let response = parser.query_message(&request).unwrap();
        assert_eq!(response.record_count, 12_000);
        assert_eq!(response.timestamp_us, 1_000_000 + index * 3);
        assert_eq!(
            number_field(&response.message, "hlog.imu.acc.1"),
            Some(if index % 2 == 0 { -100.0 } else { 100.0 })
        );
    }
    request.record_index = None;
    request.timestamp_us = Some(1_000_004);
    assert_eq!(parser.query_message(&request).unwrap().record_index, 1);
    std::fs::write(&path, [data, vec![0]].concat()).unwrap();
    assert!(parser
        .query_message(&request)
        .unwrap_err()
        .contains("changed"));
    std::fs::remove_file(path).unwrap();
}

#[test]
fn message_history_uses_the_schema_that_was_active_for_each_record() {
    use crate::session::types::SessionMessageQueryRequest;
    let schema = "format: hlog\nversion: 2\nrecords:\n  - id: 10\n    name: sensor\n    fields:\n      - value: float\n";
    let mut data = make_valid_header();
    data.extend(make_schema_record(schema));
    data.extend(make_record(10, 1_000_001, &1.25f32.to_le_bytes()));
    data.extend(make_schema_record(
        &schema.replace("value: float", "value: int32"),
    ));
    data.extend(make_record(10, 1_000_002, &(-42i32).to_le_bytes()));
    let (parser, path) = parse_indexed_test_file(&data, "message-schema-history");
    let mut request = SessionMessageQueryRequest {
        session_id: "s".into(),
        generation: 1,
        message_key: "hlog.sensor".into(),
        record_index: Some(0),
        timestamp_us: None,
    };
    assert_eq!(
        number_field(
            &parser.query_message(&request).unwrap().message,
            "hlog.sensor.value"
        ),
        Some(1.25)
    );
    request.record_index = Some(1);
    assert_eq!(
        number_field(
            &parser.query_message(&request).unwrap().message,
            "hlog.sensor.value"
        ),
        Some(-42.0)
    );
    let plot = parser
        .query_plot_data(&plot_query("hlog.sensor.value", None, None, 1000))
        .unwrap();
    assert_eq!(plot.series[0].points[0].value, 1.25);
    assert_eq!(plot.series[0].points[1].value, -42.0);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn empty_and_short_files_return_errors() {
    let mut empty = HlogAdapter::new();
    assert!(empty.on_input_closed().is_err());

    let mut short = HlogAdapter::new();
    short.on_rx(&[0; 16], 0);
    assert!(short.on_input_closed().is_err());
}
