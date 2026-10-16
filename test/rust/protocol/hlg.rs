use super::*;

const SCHEMA: &str = r#"{
      "format":"hlg","version":1,"time_base":"boot_us",
      "topic_schema_fingerprint":"0000000000000000000000000000000000000000000000000000",
      "records":[{"id":1,"topic":"hammer.imu","type":"Imu","mode":"sample","rate_hz":50}],
      "types":[
        {"name":"Imu","fields":[
          {"name":"timestamp","type":"uint64","array_length":null,"comment":"[us]"},
          {"name":"accel","type":"float32","array_length":3,"comment":"[m/s^2]"},
          {"name":"state","type":"State","array_length":null,"comment":""}
        ]},
        {"name":"State","fields":[
          {"name":"armed","type":"bool","array_length":null,"comment":""},
          {"name":"count","type":"int16","array_length":null,"comment":""}
        ]}
      ]
    }"#;

fn file_prefix(schema: &[u8]) -> Vec<u8> {
    let mut header = Vec::new();
    header.extend_from_slice(MAGIC);
    header.extend_from_slice(&1u16.to_le_bytes());
    header.extend_from_slice(&(HEADER_SIZE as u16).to_le_bytes());
    header.extend_from_slice(&1_000_000u64.to_le_bytes());
    header.extend_from_slice(&(schema.len() as u32).to_le_bytes());
    header.extend_from_slice(&crc32(schema).to_le_bytes());
    header.extend_from_slice(&crc32(&header).to_le_bytes());
    header.extend_from_slice(schema);
    header
}

fn record(id: u16, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&id.to_le_bytes());
    bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes.extend_from_slice(&crc32(&bytes).to_le_bytes());
    bytes
}

fn imu_payload() -> Vec<u8> {
    let mut payload = Vec::new();
    payload.extend_from_slice(&1_234_567u64.to_le_bytes());
    for value in [1.25f32, -2.5, 3.75] {
        payload.extend_from_slice(&value.to_le_bytes());
    }
    payload.push(1);
    payload.extend_from_slice(&(-17i16).to_le_bytes());
    payload
}

fn collect(
    adapter: &mut HlgAdapter,
    bytes: &[u8],
    chunk_size: usize,
) -> (ProtocolOutput, InputCompleteness) {
    let mut all = ProtocolOutput::new();
    for chunk in bytes.chunks(chunk_size) {
        let batch = adapter.on_rx(chunk, 0);
        all.decoded_messages.extend(batch.decoded_messages);
        all.new_channels.extend(batch.new_channels);
        all.channel_samples.extend(batch.channel_samples);
        all.logs.extend(batch.logs);
    }
    let close = adapter.on_input_closed().unwrap();
    all.decoded_messages.extend(close.output.decoded_messages);
    all.new_channels.extend(close.output.new_channels);
    all.channel_samples.extend(close.output.channel_samples);
    all.logs.extend(close.output.logs);
    (all, close.completeness)
}

#[test]
fn decodes_chunked_schema_nested_fields_and_samples() {
    let mut bytes = file_prefix(SCHEMA.as_bytes());
    bytes.extend(record(1, &imu_payload()));
    bytes.extend(record(65_535, &[]));
    let (output, completeness) = collect(&mut HlgAdapter::new(), &bytes, 7);
    assert_eq!(completeness, InputCompleteness::Complete);
    let message = &output.decoded_messages[0];
    assert_eq!(message.message_key, "hlg.hammer.imu");
    assert_eq!(message.timestamp_ms, 1234);
    assert!(message.fields.iter().any(|field| matches!(field,
        DecodedField::Boolean { key, value: true } if key == "hlg.hammer.imu.state.armed"
    )));
    assert!(output
        .channel_samples
        .iter()
        .any(|sample| sample.channel_key == "hlg.hammer.imu.accel.2" && sample.value == -2.5));
    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "hlg.hammer.imu.accel.1"
            && channel.unit.as_deref() == Some("m/s^2")));
}

#[test]
fn bad_record_crc_is_skipped_and_marks_file_partial() {
    let mut bytes = file_prefix(SCHEMA.as_bytes());
    let mut bad = record(1, &imu_payload());
    let last = bad.len() - 1;
    bad[last] ^= 0xff;
    bytes.extend(bad);
    bytes.extend(record(1, &imu_payload()));
    bytes.extend(record(65_535, &[]));
    let (output, completeness) = collect(&mut HlgAdapter::new(), &bytes, 65_536);
    assert_eq!(completeness, InputCompleteness::Partial);
    assert_eq!(output.decoded_messages.len(), 1);
    assert!(output
        .logs
        .iter()
        .any(|log| log.message.contains("CRC mismatch")));
}

#[test]
fn rejects_invalid_schema_crc() {
    let mut bytes = file_prefix(SCHEMA.as_bytes());
    bytes[HEADER_SIZE] ^= 1;
    let mut adapter = HlgAdapter::new();
    adapter.on_rx(&bytes, 0);
    assert!(adapter
        .on_input_closed()
        .err()
        .unwrap()
        .contains("schema CRC"));
}

#[test]
fn snapshot_is_emitted_only_when_complete() {
    let mut bytes = file_prefix(SCHEMA.as_bytes());
    let mut header = 2_000_000u64.to_le_bytes().to_vec();
    header.extend_from_slice(&2u16.to_le_bytes());
    bytes.extend(record(65_534, &header));
    let mut param = Vec::new();
    param.extend_from_slice(&42u16.to_le_bytes());
    param.push(2); // int32
    param.extend_from_slice(&4u16.to_le_bytes());
    param.extend_from_slice(b"GAIN");
    param.extend_from_slice(&(-3i32).to_le_bytes());
    bytes.extend(record(65_533, &param));
    let (partial, completeness) = collect(&mut HlgAdapter::new(), &bytes, 9);
    assert_eq!(completeness, InputCompleteness::Partial);
    assert!(partial.decoded_messages.is_empty());

    let mut complete = bytes;
    bytes = record(65_533, &param);
    complete.append(&mut bytes);
    complete.extend(record(65_535, &[]));
    let (output, completeness) = collect(&mut HlgAdapter::new(), &complete, 11);
    assert_eq!(completeness, InputCompleteness::Complete);
    assert_eq!(output.decoded_messages.len(), 2);
    assert_eq!(output.decoded_messages[0].message_key, "hlg.parameter.GAIN");
}

#[test]
fn truncated_tail_is_discarded() {
    let mut bytes = file_prefix(SCHEMA.as_bytes());
    let full_record = record(1, &imu_payload());
    bytes.extend_from_slice(&full_record[..full_record.len() - 3]);
    let (output, completeness) = collect(&mut HlgAdapter::new(), &bytes, 17);
    assert_eq!(completeness, InputCompleteness::Partial);
    assert!(output.decoded_messages.is_empty());
}
