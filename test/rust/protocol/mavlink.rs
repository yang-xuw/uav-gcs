use super::files::detect_remote_log_extension;
use super::parameters::{decode_param_value, encode_param_value};
use super::*;
use crate::protocol::samples::tests::FrontendSample;

#[test]
fn message_interval_command_addresses_the_clicked_source() {
    use mavlink::dialects::ardupilotmega::MavCmd;
    let mut adapter = MavlinkAdapter::new();
    let frames = adapter
        .build_tx(ProtocolTxRequest {
            command_id: "mavlink.telemetry.interval".into(),
            payload: Some(serde_json::json!({
                "requestId": "rate-1", "systemId": 7, "componentId": 2,
                "messageId": 200003, "intervalUs": 2_000_000,
            })),
        })
        .unwrap();
    let (frame, _) = extract_frame(&frames[0]);
    let frame = frame.unwrap();
    assert_eq!(
        (frame.header().system_id, frame.header().component_id),
        (255, 190)
    );
    let MavMessage::COMMAND_LONG(command) = frame.msg else {
        panic!("expected COMMAND_LONG")
    };
    assert_eq!(command.command, MavCmd::MAV_CMD_SET_MESSAGE_INTERVAL);
    assert_eq!((command.target_system, command.target_component), (7, 2));
    assert_eq!((command.param1, command.param2), (200003.0, 2_000_000.0));
    assert_eq!(
        [
            command.param3,
            command.param4,
            command.param5,
            command.param6,
            command.param7
        ],
        [0.0; 5]
    );
}

#[test]
fn tuning_telemetry_fixture_matches_wire_decoding() {
    use mavlink::dialects::ardupilotmega as common;
    let messages = [
        MavMessage::ATTITUDE(common::ATTITUDE_DATA {
            time_boot_ms: 1000,
            roll: 0.1,
            pitch: -0.2,
            yaw: 3.12,
            rollspeed: 0.3,
            pitchspeed: -0.4,
            yawspeed: 0.5,
        }),
        MavMessage::ATTITUDE_QUATERNION(common::ATTITUDE_QUATERNION_DATA {
            time_boot_ms: 1001,
            q1: 1.0,
            q2: 0.0,
            q3: 0.0,
            q4: 0.0,
            rollspeed: 0.2,
            pitchspeed: 0.3,
            yawspeed: -0.4,
            ..Default::default()
        }),
        MavMessage::ATTITUDE_TARGET(common::ATTITUDE_TARGET_DATA {
            time_boot_ms: 1002,
            q: [1.0, 0.0, 0.0, 0.0],
            body_roll_rate: 0.1,
            body_pitch_rate: 0.2,
            body_yaw_rate: 0.3,
            thrust: 0.5,
            type_mask: common::AttitudeTargetTypemask::empty(),
        }),
        MavMessage::LOCAL_POSITION_NED(common::LOCAL_POSITION_NED_DATA {
            time_boot_ms: 1003,
            x: 1.0,
            y: 2.0,
            z: -3.0,
            vx: 0.1,
            vy: 0.2,
            vz: -0.3,
        }),
        MavMessage::POSITION_TARGET_LOCAL_NED(common::POSITION_TARGET_LOCAL_NED_DATA {
            time_boot_ms: 1004,
            x: 1.5,
            y: 2.5,
            z: -3.5,
            vx: 0.2,
            vy: 0.3,
            vz: -0.4,
            coordinate_frame: common::MavFrame::MAV_FRAME_LOCAL_NED,
            type_mask: common::PositionTargetTypemask::POSITION_TARGET_TYPEMASK_Y_IGNORE
                | common::PositionTargetTypemask::POSITION_TARGET_TYPEMASK_VZ_IGNORE,
            ..Default::default()
        }),
        MavMessage::ATTITUDE_TARGET(common::ATTITUDE_TARGET_DATA {
            time_boot_ms: 1005,
            q: [1.0, 0.0, 0.0, 0.0],
            body_roll_rate: 0.2,
            type_mask:
                common::AttitudeTargetTypemask::ATTITUDE_TARGET_TYPEMASK_BODY_PITCH_RATE_IGNORE
                    | common::AttitudeTargetTypemask::ATTITUDE_TARGET_TYPEMASK_ATTITUDE_IGNORE,
            ..Default::default()
        }),
    ];
    let mut adapter = MavlinkAdapter::new();
    let mut decoded = Vec::new();
    let mut channels = Vec::new();
    let mut samples = Vec::new();
    for (index, message) in messages.into_iter().enumerate() {
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: 2,
                component_id: 1,
                sequence: index as u8,
            },
            &message,
        );
        let mut output = adapter.on_rx(raw.as_slice(), 0);
        assert_eq!(output.decoded_messages.len(), 1);
        for channel in &mut output.new_channels {
            channel.session_id = "tuning".into();
        }
        for sample in output.channel_samples.samples() {
            samples.push(FrontendSample {
                session_id: "tuning".into(),
                peer_id: None,
                timestamp_ms: 100_000.0 + index as f64,
                channel_key: sample.channel_key.into(),
                value: sample.value,
            });
        }
        channels.extend(output.new_channels);
        let mut message = output.decoded_messages.into_iter().next().unwrap();
        message.session_id = "tuning".into();
        message.timestamp_ms = 100_000 + index as u64;
        decoded.push(message);
    }
    let rendered = format!("// Generated from MAVLink wire decoding. Update with UPDATE_TUNING_TELEMETRY=1 cargo test tuning_telemetry_fixture.\nimport type {{ ChannelDescriptor, ChannelSample, DecodedMessage }} from '@src/models/session';\n\nexport const tuningTelemetryMessages = {} satisfies DecodedMessage[];\n\nexport const tuningTelemetryChannels = {} satisfies ChannelDescriptor[];\n\nexport const tuningTelemetrySamples = {} satisfies ChannelSample[];\n", serde_json::to_string_pretty(&decoded).unwrap(), serde_json::to_string_pretty(&channels).unwrap(), serde_json::to_string_pretty(&samples).unwrap());
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../test/frontend/fixtures/tuningTelemetry.generated.ts");
    if std::env::var_os("UPDATE_TUNING_TELEMETRY").is_some() {
        std::fs::write(&path, &rendered).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string(path).expect("Generate the tuning telemetry fixture"),
        rendered
    );
}

fn catalog(output: &ProtocolOutput) -> Option<&Vec<RemoteLogEntry>> {
    output.protocol_events.iter().find_map(|event| match event {
        ProtocolEvent::RemoteLogCatalog(entries) => Some(entries),
        _ => None,
    })
}
fn downloads(output: &ProtocolOutput) -> Vec<&RemoteLogDownloadProgress> {
    output
        .protocol_events
        .iter()
        .filter_map(|event| match event {
            ProtocolEvent::RemoteLogDownload(progress) => Some(progress),
            _ => None,
        })
        .collect()
}
fn deletions(output: &ProtocolOutput) -> Vec<&RemoteLogDeleteProgress> {
    output
        .protocol_events
        .iter()
        .filter_map(|event| match event {
            ProtocolEvent::RemoteLogDelete(progress) => Some(progress),
            _ => None,
        })
        .collect()
}
fn versions(output: &ProtocolOutput) -> Vec<&MavlinkAutopilotVersionEvent> {
    output
        .protocol_events
        .iter()
        .filter_map(|event| match event {
            ProtocolEvent::MavlinkAutopilotVersion(version) => Some(version),
            _ => None,
        })
        .collect()
}

fn insert_catalog_entry(adapter: &mut MavlinkAdapter, log_id: u32, total: u32) {
    adapter.catalog.entries.insert(
        log_id,
        CollectedLogEntry {
            log_id,
            size_bytes: 1024,
            num_logs: total,
            last_log_num: log_id,
        },
    );
}

fn ftp_response(
    request_sequence: u16,
    opcode: u8,
    error: Option<u8>,
) -> mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
    let mut payload = [0_u8; 251];
    payload[0..2].copy_from_slice(&request_sequence.wrapping_add(1).to_le_bytes());
    payload[3] = opcode;
    payload[4] = u8::from(error.is_some());
    payload[5] = FTP_OPCODE_REMOVE_FILE;
    if let Some(error) = error {
        payload[FTP_HEADER_LEN] = error;
    }
    mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
        target_network: 0,
        target_system: 255,
        target_component: 0,
        payload,
    }
}

fn make_temp_dir(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("uav-gcs-{}-{}", label, now_millis()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn empty_catalog_still_emits_snapshot() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.handle_refresh().unwrap();

    adapter.handle_log_entry(&mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA {
        id: 0,
        num_logs: 0,
        last_log_num: 0,
        time_utc: 0,
        size: 0,
    });

    let output = adapter.process_idle();
    assert!(catalog(&output).is_some());
    assert!(catalog(&output).unwrap().is_empty());
    assert_eq!(downloads(&output).len(), 1);
    assert!(matches!(
        downloads(&output)[0].state,
        RemoteLogDownloadState::Idle
    ));
}

#[test]
fn ftp_remove_file_frame_matches_flight_controller_contract() {
    let bytes = build_ftp_remove_file(1, 2, 0x1234, 42).unwrap();
    let (frame, consumed) = extract_frame(&bytes);
    assert_eq!(consumed, bytes.len());
    let frame = frame.expect("valid MAVLink FTP frame");
    let MavMessage::FILE_TRANSFER_PROTOCOL(message) = frame.msg else {
        panic!("expected FILE_TRANSFER_PROTOCOL");
    };

    assert_eq!(message.target_system, 1);
    assert_eq!(message.target_component, 2);
    assert_eq!(
        u16::from_le_bytes([message.payload[0], message.payload[1]]),
        0x1234
    );
    assert_eq!(message.payload[2], 0);
    assert_eq!(message.payload[3], FTP_OPCODE_REMOVE_FILE);
    assert_eq!(message.payload[5], 0);
    assert_eq!(&message.payload[8..12], &[0, 0, 0, 0]);
    let path_len = message.payload[4] as usize;
    assert_eq!(
        &message.payload[FTP_HEADER_LEN..FTP_HEADER_LEN + path_len],
        b"LOGS/LOG00042.hlog"
    );
}

#[test]
fn delete_batch_is_serial_and_refreshes_catalog_once_at_the_end() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.target_component = Some(2);
    insert_catalog_entry(&mut adapter, 7, 2);
    insert_catalog_entry(&mut adapter, 8, 2);

    let initial_frames = adapter
        .handle_delete_logs(Some(&serde_json::json!({ "logIds": [7, 8] })))
        .unwrap();
    assert_eq!(initial_frames.len(), 1);
    let first_sequence = adapter
        .deletion
        .batch
        .as_ref()
        .and_then(|batch| batch.current.as_ref())
        .unwrap()
        .sequence;

    let mut first_output = ProtocolOutput::new();
    assert!(adapter.handle_ftp_response(
        &ftp_response(first_sequence, FTP_OPCODE_ACK, None),
        &MavHeader {
            system_id: 1,
            component_id: 2,
            sequence: 0,
        },
        &mut first_output,
    ));
    assert_eq!(first_output.pending_tx.len(), 1);
    assert!(!adapter.catalog.listing);
    let second_sequence = adapter
        .deletion
        .batch
        .as_ref()
        .and_then(|batch| batch.current.as_ref())
        .unwrap()
        .sequence;

    let mut second_output = ProtocolOutput::new();
    assert!(adapter.handle_ftp_response(
        &ftp_response(second_sequence, FTP_OPCODE_ACK, None),
        &MavHeader {
            system_id: 1,
            component_id: 2,
            sequence: 0,
        },
        &mut second_output,
    ));
    assert_eq!(second_output.pending_tx.len(), 1);
    assert!(adapter.catalog.listing);
    let (refresh_frame, _) = extract_frame(&second_output.pending_tx[0]);
    assert!(matches!(
        refresh_frame.map(|frame| frame.msg),
        Some(MavMessage::LOG_REQUEST_LIST(_))
    ));

    adapter.handle_log_entry(&mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA {
        id: 0,
        num_logs: 0,
        last_log_num: 0,
        time_utc: 0,
        size: 0,
    });
    let completed = adapter.process_idle();
    assert!(catalog(&completed).is_some());
    assert!(catalog(&completed).unwrap().is_empty());
    assert!(deletions(&completed).iter().any(|progress| {
        matches!(progress.state, RemoteLogDeleteState::Complete)
            && progress.deleted_log_ids == vec![7, 8]
    }));
    assert!(adapter.deletion.batch.is_none());
}

#[test]
fn delete_nak_is_recorded_without_aborting_batch_cleanup() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.target_component = Some(2);
    insert_catalog_entry(&mut adapter, 9, 1);
    adapter
        .handle_delete_logs(Some(&serde_json::json!({ "logIds": [9] })))
        .unwrap();
    let sequence = adapter
        .deletion
        .batch
        .as_ref()
        .unwrap()
        .current
        .as_ref()
        .unwrap()
        .sequence;

    let mut output = ProtocolOutput::new();
    adapter.handle_ftp_response(
        &ftp_response(sequence, FTP_OPCODE_NAK, Some(10)),
        &MavHeader {
            system_id: 1,
            component_id: 2,
            sequence: 0,
        },
        &mut output,
    );

    let batch = adapter.deletion.batch.as_ref().unwrap();
    assert!(batch.awaiting_catalog_refresh);
    assert_eq!(batch.failures.len(), 1);
    assert_eq!(batch.failures[0].error_code, Some(10));
    assert_eq!(output.pending_tx.len(), 1);
}

#[test]
fn delete_timeout_retry_reuses_identical_frame_and_sequence() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    insert_catalog_entry(&mut adapter, 11, 1);
    let initial = adapter
        .handle_delete_logs(Some(&serde_json::json!({ "logIds": [11] })))
        .unwrap()
        .remove(0);
    let batch = adapter.deletion.batch.as_mut().unwrap();
    batch.current.as_mut().unwrap().sent_at_ms =
        now_millis().saturating_sub(FTP_DELETE_RESPONSE_TIMEOUT_MS + 1);
    let sequence = batch.current.as_ref().unwrap().sequence;

    let retry = adapter.process_idle();
    assert_eq!(retry.pending_tx, vec![initial]);
    let current = adapter
        .deletion
        .batch
        .as_ref()
        .unwrap()
        .current
        .as_ref()
        .unwrap();
    assert_eq!(current.sequence, sequence);
    assert_eq!(current.retry_count, 1);
}

#[test]
fn cancelled_download_saves_only_contiguous_prefix() {
    let mut adapter = MavlinkAdapter::new();
    let temp_dir = make_temp_dir("cancelled-prefix");

    adapter.download_root = Some(temp_dir.clone());
    adapter.target_system = Some(1);
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
    adapter.download.log_id = 3;
    adapter.download.expected_size = 64;
    adapter.download.final_path = Some(temp_dir.join("LOG00003.ulg"));
    adapter.download.temp_path = Some(temp_dir.join("LOG00003.ulg.download"));
    let mut file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(adapter.download.temp_path.as_ref().unwrap())
        .unwrap();
    std::io::Write::write_all(&mut file, &(0u8..64u8).collect::<Vec<_>>()).unwrap();
    adapter.download.file = Some(file);
    adapter.download.missing = vec![ByteRange { start: 40, end: 64 }];
    adapter.download.received = 40;
    adapter.download.active = true;

    let mut output = ProtocolOutput::new();
    adapter.finalize_download_incomplete(
        &mut output,
        "Cancelled by user",
        RemoteLogDownloadState::Cancelled,
    );

    let progress = adapter.download.pending_progress.as_ref().unwrap();
    assert!(matches!(progress.state, RemoteLogDownloadState::Cancelled));
    let path = progress.local_path.as_ref().unwrap();
    assert!(path.ends_with("LOG00003.partial.ulg"));
    let saved = std::fs::read(path).unwrap();
    assert_eq!(saved.len(), 40);
    assert_eq!(saved, (0u8..40u8).collect::<Vec<_>>());

    std::fs::remove_dir_all(temp_dir).unwrap();
}

#[test]
fn px4_catalog_uses_ulg_extension() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
    adapter.catalog.entries.insert(
        7,
        CollectedLogEntry {
            log_id: 7,
            size_bytes: 1024,
            num_logs: 1,
            last_log_num: 7,
        },
    );
    adapter.catalog.pending_emit = true;

    let output = adapter.process_idle();
    assert_eq!(catalog(&output).unwrap()[0].file_name, "LOG00007.ulg");
}

#[test]
fn px4_downloads_are_saved_in_shared_ulg_directory() {
    let mut adapter = MavlinkAdapter::new();
    let temp_dir = make_temp_dir("px4-ulg-directory");
    adapter.download_root = Some(temp_dir.clone());
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);

    adapter.prepare_download_file(4, 16).unwrap();

    assert_eq!(
        adapter.download.final_path.as_deref(),
        Some(temp_dir.join("ulg").join("LOG00004.ulg").as_path())
    );
    assert!(temp_dir.join("ulg").join("LOG00004.ulg.download").exists());

    adapter.discard_temp_download();
    std::fs::remove_dir_all(temp_dir).unwrap();
}

#[test]
fn downloaded_hlog_magic_overrides_generic_log_extension() {
    let mut adapter = MavlinkAdapter::new();
    let temp_dir = make_temp_dir("detected-hlog-extension");
    adapter.download_root = Some(temp_dir.clone());
    adapter.download.log_id = 9;
    adapter.prepare_download_file(9, 32).unwrap();

    let file = adapter.download.file.as_mut().unwrap();
    file.seek(SeekFrom::Start(0)).unwrap();
    file.write_all(b"HLOG").unwrap();

    let saved_path = adapter.finalize_download_file(None).unwrap();

    assert!(saved_path.ends_with("hlog/LOG00009.hlog"));
    assert!(std::path::Path::new(&saved_path).exists());
    assert!(!temp_dir.join("hlog").join("LOG00009.log").exists());

    std::fs::remove_dir_all(temp_dir).unwrap();
}

#[test]
fn remote_log_magic_detects_supported_openable_formats() {
    let temp_dir = make_temp_dir("remote-log-magic");
    let hlog_path = temp_dir.join("sample-a");
    let ulg_path = temp_dir.join("sample-b");
    let unknown_path = temp_dir.join("sample-c");
    std::fs::write(&hlog_path, b"HLOG payload").unwrap();
    std::fs::write(&ulg_path, b"ULog payload").unwrap();
    std::fs::write(&unknown_path, b"data payload").unwrap();

    assert_eq!(detect_remote_log_extension(&hlog_path), Some("hlog"));
    assert_eq!(detect_remote_log_extension(&ulg_path), Some("ulg"));
    assert_eq!(detect_remote_log_extension(&unknown_path), None);

    std::fs::remove_dir_all(temp_dir).unwrap();
}

#[test]
fn refresh_is_rejected_while_download_active() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.download.active = true;

    let err = adapter.handle_refresh().unwrap_err();
    assert!(err.contains("download is active"));
}

#[test]
fn active_download_log_data_is_not_emitted_as_decoded_message() {
    let mut adapter = MavlinkAdapter::new();
    let temp_dir = make_temp_dir("log-data-suppression");
    let temp_path = temp_dir.join("LOG00001.ulg.download");
    let file = OpenOptions::new()
        .create_new(true)
        .read(true)
        .write(true)
        .open(&temp_path)
        .unwrap();
    file.set_len(90).unwrap();

    adapter.download.file = Some(file);
    adapter.download.temp_path = Some(temp_path);
    adapter.download.log_id = 1;
    adapter.download.expected_size = 90;
    adapter.download.missing = vec![ByteRange { start: 0, end: 90 }];
    adapter.download.active = true;

    let msg = MavMessage::LOG_DATA(mavlink::dialects::ardupilotmega::LOG_DATA_DATA {
        id: 1,
        ofs: 0,
        count: 90,
        data: [42; 90],
    });
    let output = adapter.on_rx(&serialize_message(&msg), 0);

    assert!(output.decoded_messages.is_empty());
    assert!(output.channel_samples.is_empty());
    assert_eq!(adapter.download.received, 90);

    std::fs::remove_dir_all(temp_dir).unwrap();
}

#[test]
fn retry_requests_multiple_missing_ranges_per_round() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.download.active = true;
    adapter.download.log_id = 2;
    adapter.download.expected_size = 1_000;
    adapter.download.missing = (0..10)
        .map(|index| ByteRange {
            start: index * 100,
            end: index * 100 + 50,
        })
        .collect();
    adapter.download.last_progress_ms = now_millis().saturating_sub(DOWNLOAD_STALL_TIMEOUT_MS + 1);

    let output = adapter.process_idle();

    assert_eq!(output.pending_tx.len(), DOWNLOAD_RETRY_RANGES_PER_ROUND);
    assert_eq!(
        adapter.download.requests_sent,
        DOWNLOAD_RETRY_RANGES_PER_ROUND as u32
    );
    assert_eq!(adapter.download.retry_count, 1);
    assert_eq!(downloads(&output).len(), 1);
    assert!(matches!(
        downloads(&output)[0].state,
        RemoteLogDownloadState::Retrying
    ));
}

#[test]
fn int32_param_value_round_trips_bytewise() {
    let encoded = encode_param_value(-42.0, MavParamType::MAV_PARAM_TYPE_INT32).unwrap();
    let decoded = decode_param_value(encoded, MavParamType::MAV_PARAM_TYPE_INT32);
    assert_eq!(decoded, -42.0);
}

#[test]
fn param_set_rejects_fractional_integer_value() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    let payload = serde_json::json!({
        "name": "SYS_PARAM",
        "value": 1.25,
        "paramType": "MAV_PARAM_TYPE_INT32",
    });

    let err = adapter.handle_param_set(Some(&payload)).unwrap_err();
    assert!(err.contains("Integer parameter requires an integer value"));
}

#[test]
fn param_set_builds_frame_for_real32_param() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    let payload = serde_json::json!({
        "name": "MPC_XY_VEL_MAX",
        "value": 12.5,
        "paramType": "MAV_PARAM_TYPE_REAL32",
        "systemId": 2,
        "componentId": 1,
    });

    let frames = adapter.handle_param_set(Some(&payload)).unwrap();
    assert_eq!(frames.len(), 1);
    assert!(!frames[0].is_empty());
}

#[test]
fn px4_heartbeat_requests_autopilot_version_once() {
    let mut adapter = MavlinkAdapter::new();
    let heartbeat = MavMessage::HEARTBEAT(mavlink::dialects::ardupilotmega::HEARTBEAT_DATA {
        autopilot: MavAutopilot::MAV_AUTOPILOT_PX4,
        ..Default::default()
    });
    let bytes = serialize_message(&heartbeat);

    let first = adapter.on_rx(&bytes, 0);
    let second = adapter.on_rx(&bytes, 0);

    assert_eq!(first.pending_tx.len(), 1);
    assert!(second.pending_tx.is_empty());

    let (frame, consumed) = extract_frame(&first.pending_tx[0]);
    assert_eq!(consumed, first.pending_tx[0].len());
    let frame = frame.expect("AUTOPILOT_VERSION request frame");
    match frame.msg {
        MavMessage::COMMAND_LONG(data) => {
            assert_eq!(
                data.command,
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_REQUEST_MESSAGE
            );
            assert_eq!(data.param1, AUTOPILOT_VERSION_MESSAGE_ID);
        }
        message => panic!("unexpected request message: {message:?}"),
    }
}

#[test]
fn px4_autopilot_version_is_decoded_into_structured_output() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(255);
    adapter.target_component = Some(0);
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
    adapter.discovered_px4_targets.insert((255, 0));
    let encoded = (1_u32 << 24) | (15_u32 << 16) | (4_u32 << 8) | 192_u32;
    let version =
        MavMessage::AUTOPILOT_VERSION(mavlink::dialects::ardupilotmega::AUTOPILOT_VERSION_DATA {
            flight_sw_version: encoded,
            vendor_id: 26,
            product_id: 7,
            ..Default::default()
        });

    let output = adapter.on_rx(&serialize_message(&version), 0);

    assert_eq!(versions(&output).len(), 1);
    let event = &versions(&output)[0];
    assert_eq!(
        (event.major, event.minor, event.patch, event.version_type),
        (1, 15, 4, 192)
    );
    assert_eq!(event.flight_sw_version, encoded);
    assert_eq!(event.vendor_id, 26);
    assert_eq!(event.product_id, 7);
}

#[test]
fn px4_parameter_refresh_retries_version_discovery() {
    let mut adapter = MavlinkAdapter::new();
    adapter.target_system = Some(1);
    adapter.target_component = Some(1);
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);

    let frames = adapter.start_parameter_refresh(None).unwrap();

    assert_eq!(frames.len(), 2);
    let (request, _) = extract_frame(&frames[0]);
    assert!(matches!(
        request.expect("version request").msg,
        MavMessage::COMMAND_LONG(_)
    ));
    let (param_request, _) = extract_frame(&frames[1]);
    assert!(matches!(
        param_request.expect("parameter request").msg,
        MavMessage::PARAM_REQUEST_LIST(_)
    ));
}

#[test]
fn px4_parameter_target_is_known_even_after_a_different_vehicle_heartbeat() {
    let mut adapter = MavlinkAdapter::new();
    adapter.discovered_px4_targets.insert((1, 1));
    adapter.target_system = Some(2);
    adapter.target_component = Some(1);
    adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_GENERIC);
    let frames = adapter
        .start_parameter_refresh(Some(
            &serde_json::json!({ "systemId": 1, "componentId": 1 }),
        ))
        .unwrap();
    assert_eq!(frames.len(), 2);
    assert!(
        matches!(extract_frame(&frames[1]).0.unwrap().msg, MavMessage::PARAM_REQUEST_LIST(data) if data.target_system == 1 && data.target_component == 1)
    );
}

#[test]
fn parameter_refresh_cancellation_matches_the_active_source_and_request_id() {
    for protocol in ["standard", "hammer"] {
        let mut adapter = MavlinkAdapter::new();
        let active = serde_json::json!({
            "systemId": 7, "componentId": 1, "requestId": "current", "protocol": protocol,
        });
        adapter.start_parameter_refresh(Some(&active)).unwrap();
        let mut wrong = active.clone();
        wrong["requestId"] = serde_json::json!("previous");
        assert!(adapter.cancel_parameter_refresh(Some(&wrong)).is_err());
        wrong["requestId"] = serde_json::json!("current");
        wrong["systemId"] = serde_json::json!(8);
        assert!(adapter.cancel_parameter_refresh(Some(&wrong)).is_err());
        adapter.cancel_parameter_refresh(Some(&active)).unwrap();
        let output = adapter.on_idle(now_millis() + 10_000);
        assert!(output.protocol_events.into_iter().any(
            |event| matches!(event, ProtocolEvent::MavlinkParameterActivity(activity)
                if activity.state == "ready" && activity.request_id.as_deref() == Some("current"))
        ));
        assert!(adapter.cancel_parameter_refresh(Some(&active)).is_err());
    }
}

#[test]
fn parameter_refresh_recovers_missing_indices_and_ignores_other_sources() {
    let mut adapter = MavlinkAdapter::new();
    adapter
        .start_parameter_refresh(Some(
            &serde_json::json!({ "systemId": 1, "componentId": 1, "protocol": "standard" }),
        ))
        .unwrap();
    let parameter = |index, system| {
        let message = MavMessage::PARAM_VALUE(mavlink::dialects::ardupilotmega::PARAM_VALUE_DATA {
            param_id: format!("GAIN_{index}").as_str().into(),
            param_value: 1.,
            param_type: MavParamType::MAV_PARAM_TYPE_REAL32,
            param_index: index,
            param_count: 3,
        });
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: system,
                component_id: 1,
                sequence: index as u8,
            },
            &message,
        );
        raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
    };
    adapter.on_rx(&parameter(0, 1), 0);
    adapter.on_rx(&parameter(1, 2), 0);
    let output = adapter.on_idle(now_millis() + 2001);
    assert!(
        matches!(extract_frame(&output.pending_tx[0]).0.unwrap().msg, MavMessage::PARAM_REQUEST_READ(data) if data.param_index == 1 && data.target_system == 1)
    );
    adapter.on_rx(&parameter(1, 1), 0);
    let output = adapter.on_rx(&parameter(2, 1), 0);
    assert!(output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "ready" && event.received == 3)));
}

#[test]
fn corrupted_mavlink_checksums_are_rejected_for_both_wire_versions() {
    let message =
        MavMessage::HEARTBEAT(mavlink::dialects::ardupilotmega::HEARTBEAT_DATA::default());
    let mut v1 = Vec::new();
    mavlink::write_v1_msg(&mut v1, MavHeader::default(), &message).unwrap();
    let v2 = serialize_message(&message);
    for (valid, payload_start) in [(v1, 6), (v2, 10)] {
        assert!(extract_frame(&valid).0.is_some());
        let mut damaged = valid.clone();
        damaged[payload_start] ^= 1;
        assert!(
            extract_frame(&damaged).0.is_none(),
            "corrupted payload must not become telemetry"
        );
        damaged.extend_from_slice(&valid);
        let mut adapter = MavlinkAdapter::new();
        let output = adapter.on_rx(&damaged, 0);
        assert_eq!(
            output.decoded_messages.len(),
            1,
            "resynchronize to the following valid frame"
        );
    }
}

#[path = "mavlink/spatial_targets.rs"]
mod spatial_targets;
