use super::*;
use mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA;
use serde_json::json;

fn make_temp_dir(label: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "uav-gcs-{label}-{}-{}",
        std::process::id(),
        now_millis()
    ));
    std::fs::create_dir_all(&root).unwrap();
    root
}

fn command(adapter: &mut MavlinkAdapter, action: &str, payload: serde_json::Value) -> Vec<Vec<u8>> {
    adapter
        .build_tx(ProtocolTxRequest {
            command_id: format!("mavlink.logs.{action}"),
            payload: Some(payload),
        })
        .unwrap()
}

fn packet(frame: &[u8]) -> FILE_TRANSFER_PROTOCOL_DATA {
    let (Some(frame), _) = extract_frame(frame) else {
        panic!("Missing MAVLink frame");
    };
    let MavMessage::FILE_TRANSFER_PROTOCOL(packet) = frame.msg else {
        panic!("Expected FTP, got {}", frame.msg.message_name());
    };
    packet
}

fn reply(
    adapter: &mut MavlinkAdapter,
    request: &FILE_TRANSFER_PROTOCOL_DATA,
    session: u8,
    offset: u32,
    data: &[u8],
    final_packet: bool,
    increment: u16,
    nak: bool,
) -> ProtocolOutput {
    let mut response = FILE_TRANSFER_PROTOCOL_DATA {
        target_system: 255,
        target_component: 190,
        ..Default::default()
    };
    let sequence =
        u16::from_le_bytes(request.payload[..2].try_into().unwrap()).wrapping_add(increment);
    response.payload[..2].copy_from_slice(&sequence.to_le_bytes());
    response.payload[2] = session;
    response.payload[3] = if nak { 129 } else { 128 };
    response.payload[4] = data.len() as u8;
    response.payload[5] = request.payload[3];
    response.payload[6] = u8::from(final_packet);
    response.payload[8..12].copy_from_slice(&offset.to_le_bytes());
    response.payload[12..12 + data.len()].copy_from_slice(data);
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: request.target_system,
            component_id: request.target_component,
            sequence: 10,
        },
        &MavMessage::FILE_TRANSFER_PROTOCOL(response),
    );
    adapter.on_rx(
        &raw.as_slice()[..12 + raw.payload_length() as usize],
        now_millis(),
    )
}

fn list(adapter: &mut MavlinkAdapter, entries: &[u8]) -> ProtocolOutput {
    let frames = command(
        adapter,
        "refresh",
        json!({"systemId":7,"componentId":2,"protocol":"ftp"}),
    );
    let request = packet(&frames[0]);
    assert_eq!(
        (
            request.target_system,
            request.target_component,
            request.payload[3]
        ),
        (7, 2, 3)
    );
    assert_eq!(&request.payload[12..20], b"@MAV_LOG");
    let output = reply(adapter, &request, 0, 0, entries, false, 1, false);
    let next = packet(&output.pending_tx[0]);
    assert_eq!(
        u32::from_le_bytes(next.payload[8..12].try_into().unwrap()),
        entries.iter().filter(|byte| **byte == 0).count() as u32
    );
    reply(
        adapter,
        &next,
        0,
        u32::from_le_bytes(next.payload[8..12].try_into().unwrap()),
        &[6],
        false,
        1,
        true,
    )
}

#[test]
fn lists_ftp_names_with_case_preserved_and_counts_all_directory_entries() {
    let mut adapter = MavlinkAdapter::new();
    let output = list(
        &mut adapter,
        b"F000001.HLG\t239\0Dsubdir\0Fflight-test.hlg\t478\0",
    );
    let entries = output
        .protocol_events
        .iter()
        .find_map(|event| {
            if let ProtocolEvent::RemoteLogCatalog(entries) = event {
                Some(entries)
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries
        .iter()
        .any(|entry| entry.file_name == "000001.HLG" && entry.size_bytes == 239));
    assert!(entries
        .iter()
        .any(|entry| entry.file_name == "flight-test.hlg"));
}

struct Download {
    adapter: MavlinkAdapter,
    root: PathBuf,
    id: u32,
    open: FILE_TRANSFER_PROTOCOL_DATA,
}

impl Download {
    fn new(label: &str, size: u32) -> Self {
        let root = make_temp_dir(label);
        let mut adapter = MavlinkAdapter::new();
        adapter.set_download_root(root.clone());
        list(&mut adapter, format!("F000001.HLG\t{size}\0").as_bytes());
        let id = *adapter.catalog.entries.keys().next().unwrap();
        let open = packet(&command(&mut adapter, "download", json!({"logId":id}))[0]);
        assert_eq!(open.payload[3], 4);
        assert_eq!(
            &open.payload[12..12 + open.payload[4] as usize],
            b"@MAV_LOG/000001.HLG"
        );
        Self {
            adapter,
            root,
            id,
            open,
        }
    }

    fn opened(&mut self, size: u32) -> FILE_TRANSFER_PROTOCOL_DATA {
        let output = reply(
            &mut self.adapter,
            &self.open,
            0,
            0,
            &size.to_le_bytes(),
            false,
            1,
            false,
        );
        packet(&output.pending_tx[0])
    }

    fn close(&mut self, output: ProtocolOutput) -> RemoteLogDownloadProgress {
        assert!(!output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::RemoteLogDownload(progress) if matches!(progress.state, RemoteLogDownloadState::Complete))));
        let close = packet(&output.pending_tx[0]);
        assert_eq!(close.payload[3], 1);
        assert_eq!(close.payload[2], 0);
        let output = reply(&mut self.adapter, &close, 0, 0, &[], false, 1, false);
        assert!(output.pending_tx.is_empty()); // No LOG_REQUEST_END or ResetSessions.
        output
            .protocol_events
            .into_iter()
            .find_map(|event| match event {
                ProtocolEvent::RemoteLogDownload(progress) => Some(progress),
                _ => None,
            })
            .unwrap()
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        self.adapter.on_disconnect();
        std::fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn repairs_out_of_order_bursts_counts_unique_bytes_and_waits_for_close() {
    let mut test = Download::new("ftp-gaps", 717);
    let burst = test.opened(717);
    assert_eq!((burst.payload[3], burst.payload[4]), (15, 239));
    assert!(burst.payload[12..].iter().all(|byte| *byte == 0));
    let mut bytes = [0u8; 717];
    for (index, byte) in bytes.iter_mut().enumerate() {
        *byte = (index % 251) as u8;
    }
    bytes[..4].copy_from_slice(b"HLG\0");
    bytes[700..].fill(0); // MAVLink 2 removes trailing zero bytes on the wire.
    let first = reply(
        &mut test.adapter,
        &burst,
        0,
        239,
        &bytes[239..478],
        false,
        2,
        false,
    );
    assert!(first.decoded_messages.is_empty());
    reply(
        &mut test.adapter,
        &burst,
        0,
        239,
        &bytes[239..478],
        false,
        2,
        false,
    );
    assert_eq!(test.adapter.download.received, 239);
    let output = reply(
        &mut test.adapter,
        &burst,
        0,
        478,
        &bytes[478..],
        true,
        3,
        false,
    );
    let repair = packet(&output.pending_tx[0]);
    assert_eq!((repair.payload[3], repair.payload[4]), (5, 239));
    assert_eq!(&repair.payload[8..12], &[0; 4]);
    // A late burst response cannot complete an unrelated ReadFile request.
    reply(
        &mut test.adapter,
        &burst,
        0,
        0,
        &bytes[..239],
        false,
        1,
        false,
    );
    assert_eq!(test.adapter.download.received, 478);
    let output = reply(
        &mut test.adapter,
        &repair,
        0,
        0,
        &bytes[..239],
        false,
        1,
        false,
    );
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Complete));
    assert_eq!(progress.received_size_bytes, 717);
    assert!(progress.missing_ranges.is_empty());
    let path = PathBuf::from(progress.local_path.unwrap());
    assert_eq!(path, test.root.join("hlg/000001.HLG"));
    assert_eq!(std::fs::read(path).unwrap(), bytes);
}

#[test]
fn burst_timeout_repairs_by_offset_and_read_retries_identical_frames() {
    let mut test = Download::new("ftp-timeout", 300);
    let burst = test.opened(300);
    reply(&mut test.adapter, &burst, 0, 0, &[1; 239], false, 1, false);
    let now = now_millis() + 1001;
    let output = test.adapter.on_idle(now);
    let next = packet(&output.pending_tx[0]);
    assert_eq!(next.payload[3], 15);
    assert_eq!(
        u32::from_le_bytes(next.payload[8..12].try_into().unwrap()),
        239
    );
    // A wholly lost burst is repaired with a single ReadFile, then bounded retries.
    let output = test.adapter.on_idle(now + 1001);
    let repair_frame = output.pending_tx[0].clone();
    let repair = packet(&repair_frame);
    assert_eq!((repair.payload[3], repair.payload[4]), (5, 61));
    for attempt in 1..=3 {
        let output = test.adapter.on_idle(now + 1001 + attempt * 1001);
        assert_eq!(output.pending_tx, vec![repair_frame.clone()]);
    }
    let output = test.adapter.on_idle(now + 5005);
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Partial));
    assert_eq!(
        std::fs::read(progress.local_path.unwrap()).unwrap(),
        vec![1; 239]
    );
}

#[test]
fn cancel_while_opening_still_terminates_the_returned_session() {
    let mut test = Download::new("ftp-cancel-open", 239);
    assert!(command(&mut test.adapter, "cancel", json!({})).is_empty());
    let output = reply(
        &mut test.adapter,
        &test.open,
        0,
        0,
        &239u32.to_le_bytes(),
        false,
        1,
        false,
    );
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Cancelled));
    assert!(progress.local_path.is_none());
}

#[test]
fn premature_eof_does_not_finish_a_file_with_missing_bytes() {
    let mut test = Download::new("ftp-early-eof", 478);
    let burst = test.opened(478);
    reply(&mut test.adapter, &burst, 0, 0, &[7; 239], false, 1, false);
    let output = reply(&mut test.adapter, &burst, 0, 239, &[6], false, 2, true);
    let read = packet(&output.pending_tx[0]);
    assert_eq!(read.payload[3], 5);
    let output = reply(&mut test.adapter, &read, 0, 239, &[6], false, 1, true);
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Partial));
    assert_eq!(progress.received_size_bytes, 239);
    assert_eq!(progress.missing_ranges[0].start, 239);
}

#[test]
fn open_size_is_authoritative_and_empty_files_are_closed_without_reads() {
    let mut test = Download::new("ftp-empty", 200);
    let output = reply(
        &mut test.adapter,
        &test.open,
        0,
        0,
        &0u32.to_le_bytes(),
        false,
        1,
        false,
    );
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Complete));
    assert_eq!(progress.expected_size_bytes, 0);
    assert!(std::fs::read(progress.local_path.unwrap())
        .unwrap()
        .is_empty());
}

#[test]
fn unrelated_source_session_sequence_and_legacy_data_cannot_write_ftp_files() {
    let mut test = Download::new("ftp-source", 239);
    let burst = test.opened(239);
    let mut other = burst.clone();
    other.target_system = 8;
    reply(&mut test.adapter, &other, 0, 0, &[1; 239], true, 1, false);
    reply(&mut test.adapter, &burst, 1, 0, &[1; 239], true, 1, false);
    reply(&mut test.adapter, &burst, 0, 0, &[1; 239], true, 33, false);
    let message = MavMessage::LOG_DATA(mavlink::dialects::ardupilotmega::LOG_DATA_DATA {
        id: test.id as u16,
        ofs: 0,
        count: 90,
        data: [9; 90],
    });
    test.adapter
        .on_rx(&serialize_message(&message), now_millis());
    assert_eq!(test.adapter.download.received, 0);
    let output = reply(&mut test.adapter, &burst, 0, 0, &[2; 239], true, 1, false);
    assert!(matches!(
        test.close(output).state,
        RemoteLogDownloadState::Complete
    ));
}

#[test]
fn delete_uses_exact_virtual_path_and_protected_files_report_failure_then_refresh() {
    let mut adapter = MavlinkAdapter::new();
    list(&mut adapter, b"F000010.HLG\t239\0");
    let id = *adapter.catalog.entries.keys().next().unwrap();
    let remove = packet(&command(&mut adapter, "delete", json!({"logIds":[id]}))[0]);
    assert_eq!(remove.payload[3], 8);
    assert_eq!(
        &remove.payload[12..12 + remove.payload[4] as usize],
        b"@MAV_LOG/000010.HLG"
    );
    let output = reply(&mut adapter, &remove, 0, 0, &[9], false, 1, true);
    let refresh = packet(&output.pending_tx[0]);
    assert_eq!(refresh.payload[3], 3);
    let output = reply(&mut adapter, &refresh, 0, 0, &[6], false, 1, true);
    let progress = output
        .protocol_events
        .into_iter()
        .find_map(|event| match event {
            ProtocolEvent::RemoteLogDelete(progress) => Some(progress),
            _ => None,
        })
        .unwrap();
    assert!(matches!(progress.state, RemoteLogDeleteState::Error));
    assert_eq!(progress.failures[0].error_code, Some(9));
    assert!(progress.deleted_log_ids.is_empty());
}

#[test]
fn burst_sequences_wrap_and_batch_end_starts_the_next_burst() {
    let mut test = Download::new("ftp-wrap", 500);
    test.adapter.ftp.next_sequence = u16::MAX;
    let burst = test.opened(500);
    assert_eq!(&burst.payload[..2], &u16::MAX.to_le_bytes());
    reply(&mut test.adapter, &burst, 0, 0, &[3; 239], false, 1, false);
    let output = reply(&mut test.adapter, &burst, 0, 239, &[4; 239], true, 2, false);
    let next = packet(&output.pending_tx[0]);
    assert_eq!(next.payload[3], 15);
    assert_eq!(
        u32::from_le_bytes(next.payload[8..12].try_into().unwrap()),
        478
    );
    let output = reply(&mut test.adapter, &next, 0, 478, &[0; 22], true, 1, false);
    let progress = test.close(output);
    assert_eq!(progress.received_size_bytes, 500);
}

#[test]
fn malformed_open_and_failed_local_allocation_still_close_the_file() {
    let mut test = Download::new("ftp-malformed-open", 239);
    let output = reply(
        &mut test.adapter,
        &test.open,
        0,
        0,
        &[1, 2],
        false,
        1,
        false,
    );
    assert!(matches!(
        test.close(output).state,
        RemoteLogDownloadState::Error
    ));
    test.open = packet(&command(&mut test.adapter, "download", json!({"logId": test.id}))[0]);
    std::fs::write(test.root.join("hlg"), "not a directory").unwrap();
    let output = reply(
        &mut test.adapter,
        &test.open,
        0,
        0,
        &239u32.to_le_bytes(),
        false,
        1,
        false,
    );
    assert!(matches!(
        test.close(output).state,
        RemoteLogDownloadState::Error
    ));
}

#[test]
fn timeout_retries_are_bounded_and_unsupported_directory_is_not_retried() {
    let mut adapter = MavlinkAdapter::new();
    let frames = command(
        &mut adapter,
        "refresh",
        json!({"systemId":7,"componentId":2,"protocol":"ftp"}),
    );
    let now = now_millis();
    for attempt in 1..=3 {
        assert_eq!(adapter.on_idle(now + attempt * 1001).pending_tx, frames);
    }
    let output = adapter.on_idle(now + 4004);
    assert!(output.pending_tx.is_empty());
    assert!(!adapter.catalog.listing);
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::RemoteLogDownload(progress) if matches!(progress.state, RemoteLogDownloadState::Error))));
    let frames = command(
        &mut adapter,
        "refresh",
        json!({"systemId":7,"componentId":2,"protocol":"ftp"}),
    );
    let output = reply(
        &mut adapter,
        &packet(&frames[0]),
        0,
        0,
        &[7],
        false,
        1,
        true,
    );
    assert!(output.pending_tx.is_empty());
    assert!(adapter.on_idle(now + 9009).pending_tx.is_empty());
}

#[test]
fn cancelled_transfer_keeps_only_contiguous_data_and_disconnect_discards_temp_file() {
    let mut test = Download::new("ftp-cancel-partial", 717);
    let burst = test.opened(717);
    reply(&mut test.adapter, &burst, 0, 0, &[3; 239], false, 1, false);
    reply(
        &mut test.adapter,
        &burst,
        0,
        478,
        &[8; 239],
        false,
        3,
        false,
    );
    let mut output = ProtocolOutput::new();
    output.pending_tx = command(&mut test.adapter, "cancel", json!({}));
    let progress = test.close(output);
    assert!(matches!(progress.state, RemoteLogDownloadState::Cancelled));
    assert_eq!(
        std::fs::read(progress.local_path.unwrap()).unwrap(),
        vec![3; 239]
    );
    test.open = packet(&command(&mut test.adapter, "download", json!({"logId": test.id}))[0]);
    test.opened(717);
    let path = test.adapter.download.temp_path.clone().unwrap();
    assert!(path.exists());
    test.adapter.on_disconnect();
    assert!(!path.exists());
    assert!(!test.adapter.ftp.busy());
}

#[test]
fn explicit_standard_log_target_is_pinned_even_when_another_heartbeat_arrives() {
    let mut adapter = MavlinkAdapter::new();
    let frames = command(
        &mut adapter,
        "refresh",
        json!({"systemId":7,"componentId":2,"protocol":"standard"}),
    );
    let MavMessage::LOG_REQUEST_LIST(request) = extract_frame(&frames[0]).0.unwrap().msg else {
        panic!("Expected legacy catalog request");
    };
    assert_eq!((request.target_system, request.target_component), (7, 2));
    adapter.target_system = Some(8);
    adapter.target_component = Some(1);
    assert_eq!(adapter.log_target(), Some((7, 2)));
    assert!(adapter
        .build_tx(ProtocolTxRequest {
            command_id: "mavlink.logs.download".into(),
            payload: Some(json!({"systemId":8,"componentId":1,"logId":0}))
        })
        .is_err());
}

#[test]
fn frontend_ftp_catalog_matches_decoded_wire_entries() {
    let mut adapter = MavlinkAdapter::new();
    let output = list(
        &mut adapter,
        b"F000010.HLG\t1329101\0F000009.hlg\t1542000\0",
    );
    let entries = output
        .protocol_events
        .into_iter()
        .find_map(|event| match event {
            ProtocolEvent::RemoteLogCatalog(entries) => Some(entries),
            _ => None,
        })
        .unwrap();
    let fixture = format!("// Generated by Rust FTP tests. Update with UPDATE_FTP_FIXTURE=1 cargo test frontend_ftp_catalog.\nimport type {{ RemoteLogEntry }} from '@src/models/session';\n\nexport const ftpCatalog = {} satisfies RemoteLogEntry[];\n", serde_json::to_string_pretty(&entries).unwrap());
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../test/frontend/fixtures/ftpLogs.generated.ts");
    if std::env::var_os("UPDATE_FTP_FIXTURE").is_some() {
        std::fs::write(&path, &fixture).unwrap();
    }
    assert_eq!(std::fs::read_to_string(path).unwrap(), fixture);
}
