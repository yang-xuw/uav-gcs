use super::*;

fn request(index: Option<u64>, time: Option<u64>) -> SessionMessageQueryRequest {
    SessionMessageQueryRequest {
        session_id: "s".into(),
        generation: 1,
        message_key: "topic".into(),
        record_index: index,
        timestamp_us: time,
    }
}

#[test]
fn time_selection_keeps_microseconds_duplicates_and_out_of_order_records() {
    let mut history = MessageHistoryIndex::default();
    history.push("topic", 1003, 10);
    history.push("topic", 1001, 20);
    history.push("topic", 1001, 30);
    assert!(history.select(&request(None, None)).is_err());
    history.finalize();
    assert_eq!(
        history
            .select(&request(Some(0), None))
            .unwrap()
            .location
            .file_offset,
        20
    );
    assert_eq!(
        history
            .select(&request(Some(1), None))
            .unwrap()
            .location
            .file_offset,
        30
    );
    assert_eq!(
        history
            .select(&request(None, Some(1002)))
            .unwrap()
            .location
            .file_offset,
        30
    );
    assert_eq!(history.select(&request(None, Some(999))).unwrap().index, 0);
    assert_eq!(history.select(&request(None, Some(9999))).unwrap().index, 2);
    assert!(history.select(&request(Some(3), None)).is_err());
    assert!(history.select(&request(Some(0), Some(1001))).is_err());
    assert_eq!(history.count("topic"), 3);
}
