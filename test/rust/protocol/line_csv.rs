use super::*;

#[test]
fn parses_time_and_variable_numeric_fields() {
    let mut adapter = LineCsvAdapter::new();

    let output = adapter.on_rx(b"pos: 10, 1.012, -1.013\n", 1234);

    assert_eq!(output.decoded_messages.len(), 1);
    assert!(output
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.time" && sample.value == 0.01));
    assert!(output
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.1" && sample.value == 1.012));
    assert!(output
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.2" && sample.value == -1.013));
}

#[test]
fn keeps_partial_frame_until_newline() {
    let mut adapter = LineCsvAdapter::new();

    let output1 = adapter.on_rx(b"pos: 10, 1", 100);
    let output2 = adapter.on_rx(b".5\n", 101);

    assert!(output1.decoded_messages.is_empty());
    assert!(output2
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.1" && sample.value == 1.5));
}

#[test]
fn keeps_frame_across_many_incomplete_chunks() {
    let mut adapter = LineCsvAdapter::new();

    let output1 = adapter.on_rx(b"pos", 100);
    let output2 = adapter.on_rx(b": 10", 101);
    let output3 = adapter.on_rx(b", 1.", 102);
    let output4 = adapter.on_rx(b"5\n", 103);

    assert!(output1.decoded_messages.is_empty());
    assert!(output2.decoded_messages.is_empty());
    assert!(output3.decoded_messages.is_empty());
    assert_eq!(output4.decoded_messages.len(), 1);
    assert!(output4
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.1" && sample.value == 1.5));
}

#[test]
fn continues_after_malformed_complete_line() {
    let mut adapter = LineCsvAdapter::new();

    let output = adapter.on_rx(b"broken\npos: 10, 1.5\n", 100);

    assert_eq!(output.decoded_messages.len(), 1);
    assert!(output
        .logs
        .iter()
        .any(|log| log.message.contains("missing ':'")));
    assert!(output
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.1" && sample.value == 1.5));
}

#[test]
fn retains_recent_bytes_after_unbounded_partial_frame() {
    let mut adapter = LineCsvAdapter::new();

    let long_prefix = vec![b'x'; MAX_BUFFERED_BYTES + 128];
    let output1 = adapter.on_rx(&long_prefix, 100);
    let output2 = adapter.on_rx(b"\npos: 10, 1\n", 101);

    assert!(output1
        .logs
        .iter()
        .any(|log| log.message.contains("retained latest")));
    assert_eq!(output2.decoded_messages.len(), 1);
    assert!(output2
        .logs
        .iter()
        .any(|log| log.message.contains("missing ':'")));
    assert!(output2
        .channel_samples
        .samples()
        .iter()
        .any(|sample| sample.channel_key == "pos.1" && sample.value == 1.0));
}

#[test]
fn emits_new_descriptors_when_message_grows() {
    let mut adapter = LineCsvAdapter::new();

    let output = adapter.on_rx(b"pos: 10, 1\npos: 11, 2, 3, 4\n", 100);

    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "pos.time"
            && channel.source_message_name.as_deref() == Some("pos")));
    assert!(output
        .new_channels
        .iter()
        .any(|channel| channel.channel_key == "pos.3"
            && channel.source_field_key.as_deref() == Some("pos.3")));
}

#[test]
fn rejects_non_integer_timestamp() {
    let mut adapter = LineCsvAdapter::new();

    let output = adapter.on_rx(b"pos: 10.5, 1\n", 100);

    assert!(output.decoded_messages.is_empty());
    assert!(output
        .logs
        .iter()
        .any(|log| log.message.contains("timestamp")));
}

#[test]
fn non_finite_values_do_not_poison_numeric_history_or_archives() {
    let mut adapter = LineCsvAdapter::new();
    let output = adapter.on_rx(b"pos: 1, NaN\npos: 2, inf\npos: 3, 1.25\n", 100);
    assert_eq!(output.decoded_messages.len(), 1);
    assert_eq!(output.logs.len(), 2);
    assert!(output
        .channel_samples
        .samples()
        .iter()
        .all(|sample| sample.value.is_finite()));
    assert_eq!(output.channel_samples.pairs("pos.1"), vec![(100.0, 1.25)]);
}
