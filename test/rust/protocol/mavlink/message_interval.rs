use super::*;

fn request(message_id: u32, interval_us: i64) -> serde_json::Value {
    serde_json::json!({ "requestId": format!("rate-{message_id}"), "systemId": 7, "componentId": 2, "messageId": message_id, "intervalUs": interval_us })
}

fn ack(
    adapter: &mut MavlinkAdapter,
    source: (u8, u8),
    destination: (u8, u8),
    result: MavResult,
) -> ProtocolOutput {
    let message = MavMessage::COMMAND_ACK(COMMAND_ACK_DATA {
        command: MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL,
        result,
        target_system: destination.0,
        target_component: destination.1,
        ..Default::default()
    });
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: source.0,
            component_id: source.1,
            sequence: 1,
        },
        &message,
    );
    adapter.on_rx(raw.as_slice(), 0)
}

fn states(output: &ProtocolOutput) -> Vec<MessageIntervalState> {
    output
        .protocol_events
        .iter()
        .filter_map(|event| match event {
            ProtocolEvent::MavlinkMessageInterval(event) => Some(event.state),
            _ => None,
        })
        .collect()
}

#[test]
fn accepts_only_matching_source_and_host_acknowledgements() {
    let mut adapter = MavlinkAdapter::new();
    adapter
        .set_message_interval(Some(&request(200003, 20_000)))
        .unwrap();
    assert!(!states(&ack(
        &mut adapter,
        (8, 2),
        (255, 190),
        MavResult::MAV_RESULT_ACCEPTED
    ))
    .contains(&MessageIntervalState::Accepted));
    assert!(states(&ack(
        &mut adapter,
        (7, 3),
        (255, 190),
        MavResult::MAV_RESULT_ACCEPTED
    ))
    .is_empty());
    assert!(states(&ack(
        &mut adapter,
        (7, 2),
        (254, 190),
        MavResult::MAV_RESULT_ACCEPTED
    ))
    .is_empty());
    assert_eq!(
        states(&ack(
            &mut adapter,
            (7, 2),
            (255, 190),
            MavResult::MAV_RESULT_IN_PROGRESS
        )),
        vec![MessageIntervalState::Pending]
    );
    assert!(adapter
        .set_message_interval(Some(&request(200004, 20_000)))
        .is_err());
    assert_eq!(
        states(&ack(
            &mut adapter,
            (7, 2),
            (0, 0),
            MavResult::MAV_RESULT_ACCEPTED
        )),
        vec![MessageIntervalState::Accepted]
    );
    assert!(adapter
        .set_message_interval(Some(&request(200004, 20_000)))
        .is_ok());
}

#[test]
fn supports_stop_default_fractional_hz_and_rejects_invalid_wire_values() {
    for interval in [-1, 0, 2_000_000, MAX_INTERVAL_US] {
        let mut adapter = MavlinkAdapter::new();
        let frames = adapter
            .set_message_interval(Some(&request(200003, interval)))
            .unwrap();
        let (frame, _) = extract_frame(&frames[0]);
        let MavMessage::COMMAND_LONG(command) = frame.unwrap().msg else {
            panic!("expected command")
        };
        assert_eq!(command.param2, interval as f32);
    }
    for (id, interval) in [
        (0, 20_000),
        (0x0100_0000, 20_000),
        (1, -2),
        (1, i32::MAX as i64),
    ] {
        assert!(MavlinkAdapter::new()
            .set_message_interval(Some(&request(id, interval)))
            .is_err());
    }
}

#[test]
fn retries_the_same_stream_then_keeps_timeout_unconfirmed_and_accepts_late_ack() {
    let mut adapter = MavlinkAdapter::new();
    let body = request(200003, 20_000);
    adapter.set_message_interval(Some(&body)).unwrap();
    let started = adapter.message_intervals.pending.as_ref().unwrap().sent_at;
    for retry in 1..=2 {
        let mut output = ProtocolOutput::new();
        adapter.message_interval_idle(started + ACK_TIMEOUT_MS * retry, &mut output);
        assert_eq!(output.pending_tx.len(), 1);
        let (frame, _) = extract_frame(&output.pending_tx[0]);
        let MavMessage::COMMAND_LONG(command) = frame.unwrap().msg else {
            panic!("expected command")
        };
        assert_eq!(command.confirmation, retry as u8);
        assert_eq!((command.param1, command.param2), (200003.0, 20_000.0));
    }
    let mut output = ProtocolOutput::new();
    adapter.message_interval_idle(started + ACK_TIMEOUT_MS * 3, &mut output);
    assert_eq!(states(&output), vec![MessageIntervalState::Unconfirmed]);
    assert!(output.pending_tx.is_empty());
    assert!(adapter
        .set_message_interval(Some(&request(200004, 10_000)))
        .is_err());
    assert!(adapter
        .set_message_interval(Some(&request(200003, 10_000)))
        .is_err());
    assert_eq!(
        states(&ack(
            &mut adapter,
            (7, 2),
            (255, 190),
            MavResult::MAV_RESULT_ACCEPTED
        )),
        vec![MessageIntervalState::Accepted]
    );
}

#[test]
fn retried_commands_drain_duplicate_acknowledgements_before_another_stream() {
    let mut adapter = MavlinkAdapter::new();
    adapter
        .set_message_interval(Some(&request(200003, 20_000)))
        .unwrap();
    let started = adapter.message_intervals.pending.as_ref().unwrap().sent_at;
    adapter.message_interval_idle(started + ACK_TIMEOUT_MS, &mut ProtocolOutput::new());
    let output = ack(
        &mut adapter,
        (7, 2),
        (255, 190),
        MavResult::MAV_RESULT_ACCEPTED,
    );
    let deadline = output
        .protocol_events
        .iter()
        .find_map(|event| match event {
            ProtocolEvent::MavlinkMessageInterval(event) => event.available_after_ms,
            _ => None,
        })
        .unwrap();
    assert!(adapter
        .set_message_interval(Some(&request(200004, 20_000)))
        .is_err());
    assert!(states(&ack(
        &mut adapter,
        (7, 2),
        (255, 190),
        MavResult::MAV_RESULT_ACCEPTED
    ))
    .is_empty());
    adapter.message_interval_idle(deadline, &mut ProtocolOutput::new());
    assert!(adapter
        .set_message_interval(Some(&request(200004, 20_000)))
        .is_ok());
}

#[test]
fn denial_is_final_and_disconnect_releases_unfinished_transactions() {
    let mut adapter = MavlinkAdapter::new();
    adapter
        .set_message_interval(Some(&request(200003, 20_000)))
        .unwrap();
    let output = ack(
        &mut adapter,
        (7, 2),
        (255, 190),
        MavResult::MAV_RESULT_UNSUPPORTED,
    );
    let ProtocolEvent::MavlinkMessageInterval(event) = output.protocol_events.last().unwrap()
    else {
        panic!("expected status")
    };
    assert_eq!(event.state, MessageIntervalState::Rejected);
    assert!(event.message.as_ref().unwrap().contains("UNSUPPORTED"));
    adapter
        .set_message_interval(Some(&request(200004, 20_000)))
        .unwrap();
    adapter.on_disconnect();
    assert!(adapter
        .set_message_interval(Some(&request(30, 100_000)))
        .is_ok());
}
