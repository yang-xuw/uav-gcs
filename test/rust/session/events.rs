use super::*;

#[test]
fn empty_catalog_keeps_its_session_and_peer_on_the_wire() {
    let peer = TransportPeer {
        id: "udp-2".into(),
        addr: "127.0.0.1:14550".into(),
    };
    let value = serde_json::to_value(catalog_snapshot("session", Some(&peer), vec![])).unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "sessionId": "session", "peerId": "udp-2", "entries": [] })
    );
}

#[test]
fn direct_connection_empty_catalog_also_identifies_the_session() {
    let value = serde_json::to_value(catalog_snapshot("serial", None, vec![])).unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "sessionId": "serial", "entries": [] })
    );
}

#[test]
fn bulk_parameters_are_batched_by_serialized_size_without_dropping_records() {
    let records = (0..3)
        .map(|index| crate::session::types::MavlinkParameterValueEvent {
            name: format!("parameter-{index}"),
            metadata: Some(serde_json::json!({ "description": "中文".repeat(60000) })),
            ..Default::default()
        })
        .collect::<Vec<_>>();
    let batches = parameter_batches(&records);
    assert_eq!(batches.len(), 3);
    assert_eq!(
        batches.iter().map(|batch| batch.len()).sum::<usize>(),
        records.len()
    );
    for batch in batches {
        assert!(serde_json::to_vec(batch).unwrap().len() <= PARAMETER_BATCH_BYTES);
    }
}

#[test]
fn typescript_session_contract_snapshot_matches_rust_serialization() {
    use crate::session::types::*;
    use serde_json::{json, Value};
    use std::fmt::Write;

    let mut events: Vec<Value> = Vec::new();
    macro_rules! event {
        ($name:literal, $payload:expr) => {
            events.push(
                serde_json::to_value(SessionEvent {
                    delivery_id: if $name == "session-status" {
                        None
                    } else {
                        Some(events.len() as u64 + 1)
                    },
                    session_id: "s".into(),
                    generation: 2,
                    name: $name.into(),
                    payload: $payload,
                })
                .unwrap(),
            );
        };
    }
    let log_snapshot = LogParameterSnapshot {
        session_id: "s".into(),
        snapshot_id: "120".into(),
        timestamp_us: "2000001".into(),
        parameters: vec![LogParameterValue {
            name: "debug.counter".into(),
            parameter_id: 42,
            protocol: "hammer",
            param_type: "HAMMER_PARAM_TYPE_5".into(),
            element_count: 1,
            value_size: 8,
            value: json!(u64::MAX.to_string()),
            read_error: None,
        }],
    };
    for chunk in snapshot_chunks(&log_snapshot) {
        event!("session-log-parameter-snapshot", chunk);
    }
    event!(
        "session-mavlink-param-activity",
        vec![MavlinkParameterActivityEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: Some("127.0.0.1:1".into()),
            system_id: 1,
            component_id: 1,
            protocol: "hammer".into(),
            state: "storage-error".into(),
            received: 4,
            total: 4,
            message: Some("RAM updated; storage failed".into()),
            request_id: Some("write-1".into()),
            parameter_id: Some(42),
            timestamp_ms: 7,
            transfer: None,
        }]
    );
    event!(
        "session-mavlink-param-batch",
        vec![ParameterBatchEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: None,
            system_id: 1,
            component_id: 1,
            batch_id: "batch-1".into(),
            state: "failed".into(),
            timestamp_ms: 10,
            message: Some("Storage failed".into()),
            items: vec![
                ParameterBatchItem {
                    parameter_id: 0x800,
                    name: "motor.output[0].position".into(),
                    value: json!([0.1, 0.2, 0.3]),
                    state: "saved".into(),
                    message: None
                },
                ParameterBatchItem {
                    parameter_id: 0x620,
                    name: "servo.output[0].reverse".into(),
                    value: json!(true),
                    state: "storage-error".into(),
                    message: Some("RAM updated".into())
                }
            ],
        }]
    );
    event!(
        "session-mavlink-param-definitions",
        vec![MavlinkParameterDefinitionsEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: None,
            system_id: 1,
            component_id: 1,
            metadata_hash: Some("v1-definition-hash".into()),
            timestamp_ms: 12,
            actuator_capabilities: ActuatorCapabilitiesReport {
                state: "ready".into(),
                message: None,
                value: Some(ActuatorCapabilities {
                    format_version: 1,
                    ports: vec![ActuatorPortCapability {
                        id: 12,
                        name: "OUT12".into(),
                        group: 3,
                        protocols: vec!["pwm".into()]
                    }],
                    groups: vec![ActuatorGroupCapability {
                        id: 3,
                        shared_protocol: true,
                        shared_rate: true
                    }],
                    limits: ActuatorCapabilityLimits {
                        exclusive_ports: true,
                        max_dshot_channels: 4
                    },
                })
            },
        }]
    );
    event!(
        "session-mavlink-param-activity",
        vec![MavlinkParameterActivityEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: None,
            system_id: 1,
            component_id: 1,
            protocol: "hammer".into(),
            state: "loading".into(),
            received: 0,
            total: 234,
            message: None,
            request_id: None,
            parameter_id: None,
            timestamp_ms: 8,
            transfer: Some(MavlinkParameterTransferProgress {
                phase: "values".into(),
                received_bytes: 448,
                total_bytes: 1037
            }),
        }]
    );
    for status in [
        SessionStatus::Idle,
        SessionStatus::Connecting,
        SessionStatus::Connected,
        SessionStatus::Loading,
        SessionStatus::Ready,
        SessionStatus::Disconnecting,
        SessionStatus::Error,
    ] {
        event!(
            "session-status",
            SessionStatusEvent {
                session_id: "s".into(),
                status,
                message: Some("message".into())
            }
        );
    }
    for status in [
        RepeatSendStatus::Started,
        RepeatSendStatus::Progress,
        RepeatSendStatus::Complete,
        RepeatSendStatus::Stopped,
        RepeatSendStatus::Error,
    ] {
        event!(
            "session-repeat-send",
            SessionRepeatSendEvent {
                session_id: "s".into(),
                run_id: 1,
                status,
                sent_count: 2,
                total_count: Some(3),
                message: Some("message".into())
            }
        );
    }
    event!(
        "session-raw-frames",
        vec![RawFrameEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: Some("127.0.0.1:1".into()),
            frame_id: "2:1".into(),
            timestamp_ms: 1,
            direction: RawDirection::Rx,
            size_bytes: 1,
            text_preview: None,
            hex_preview: "00".into(),
            truncated: false,
        }]
    );
    event!(
        "session-decoded-messages",
        vec![DecodedMessage {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: Some("127.0.0.1:1".into()),
            message_key: "m".into(),
            message_name: "m".into(),
            timestamp_ms: 1,
            fields: vec![
                DecodedField::Number {
                    key: "n".into(),
                    value: f64::NAN,
                    unit: Some("m".into())
                },
                DecodedField::String {
                    key: "s".into(),
                    value: "text".into()
                },
                DecodedField::Boolean {
                    key: "b".into(),
                    value: true
                },
                DecodedField::Array {
                    key: "a".into(),
                    value: vec![json!(1), json!(null), json!({"nested": true})]
                },
            ],
            meta: Some(json!({"count": 1, "flag": true, "note": "value", "missing": null})),
        }]
    );
    event!(
        "session-channel-descriptors",
        vec![ChannelDescriptor {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: Some("127.0.0.1:1".into()),
            channel_key: "v".into(),
            display_name: "Value".into(),
            unit: Some("m".into()),
            source_message_name: Some("m".into()),
            source_field_key: Some("v".into()),
            tags: Some(vec!["altitude".into()]),
        }]
    );
    // Numeric samples travel as binary frames on the same ordered stream.
    let sample_peer = TransportPeer {
        id: "p".into(),
        addr: "127.0.0.1:1".into(),
    };
    let sample_frames = [
        crate::session::sample_frame::encode_frame(
            &crate::session::sample_frame::SampleFrameHeader {
                session_id: "s",
                generation: 2,
                delivery_id: events.len() as u64 + 1,
                peer: Some(&sample_peer),
            },
            &[
                ("v", &[1.125, 1.25]),
                ("peer:p:温度", &[1000.001, -0.0, 1000.002, 5e-324]),
            ],
        ),
        crate::session::sample_frame::encode_frame(
            &crate::session::sample_frame::SampleFrameHeader {
                session_id: "s",
                generation: 2,
                delivery_id: u64::from(u32::MAX) + 1,
                peer: None,
            },
            &[("v", &[2.0, 3.5])],
        ),
    ];
    for level in [LogLevel::Info, LogLevel::Warn, LogLevel::Error] {
        event!(
            "session-logs",
            vec![SessionLogEntry {
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                timestamp_ms: 1,
                level,
                message: "text".into()
            }]
        );
    }
    event!(
        "session-mavlink-params",
        vec![
            MavlinkParameterValueEvent {
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                name: "GAIN".into(),
                value: serde_json::json!(1.25),
                param_type: "MAV_PARAM_TYPE_REAL32".into(),
                param_index: 0,
                param_count: 1,
                timestamp_ms: 1,
                system_id: 1,
                component_id: 1,
                protocol: None,
                parameter_id: None,
                element_count: None,
                value_size: None,
                metadata: None,
                read_error: None,
            },
            MavlinkParameterValueEvent {
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                name: "system.serials".into(),
                value: json!(["0", u64::MAX.to_string()]),
                param_type: "HAMMER_PARAM_TYPE_5".into(),
                param_index: 0,
                param_count: 1,
                timestamp_ms: 1,
                system_id: 1,
                component_id: 1,
                protocol: Some("hammer".into()),
                parameter_id: Some(42),
                element_count: Some(2),
                value_size: Some(16),
                metadata: Some(
                    json!({ "description": "Serial numbers", "defaultValue": ["0", "0"] })
                ),
                read_error: None,
            }
        ]
    );
    event!(
        "session-mavlink-autopilot-versions",
        vec![MavlinkAutopilotVersionEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: Some("127.0.0.1:1".into()),
            system_id: 1,
            component_id: 1,
            flight_sw_version: 1,
            major: 1,
            minor: 2,
            patch: 3,
            version_type: 4,
            vendor_id: 5,
            product_id: 6,
            timestamp_ms: 7,
        }]
    );
    event!(
        "session-mavlink-shell-output",
        vec![MavlinkShellOutputEvent {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            peer_addr: None,
            shell_id: "shell-1".into(),
            sequence: 1,
            data: vec![110, 115, 104, 62, 32],
        }]
    );
    for state in [
        MessageIntervalState::Pending,
        MessageIntervalState::Accepted,
        MessageIntervalState::Rejected,
        MessageIntervalState::Unconfirmed,
    ] {
        event!(
            "session-mavlink-message-interval",
            vec![MavlinkMessageIntervalEvent {
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: None,
                system_id: 1,
                component_id: 1,
                message_id: 200003,
                request_id: "rate-1".into(),
                interval_us: 20_000,
                state,
                message: None,
                available_after_ms: Some(7_000),
                timestamp_ms: 1_000,
            }]
        );
    }
    event!(
        "session-peers",
        SessionPeerSnapshotEvent {
            session_id: "s".into(),
            peers: vec![SessionPeerInfo {
                peer_id: "p".into(),
                peer_addr: "127.0.0.1:1".into(),
                connected: false,
                connected_at_ms: 1,
                disconnected_at_ms: Some(2),
                rx_bytes: 3,
                tx_bytes: 4,
                last_rx_ms: Some(1),
                last_tx_ms: Some(1),
            }]
        }
    );
    event!(
        "session-remote-log-catalog",
        RemoteLogCatalogSnapshot {
            session_id: "s".into(),
            peer_id: Some("p".into()),
            entries: vec![RemoteLogEntry {
                system_id: None,
                component_id: None,
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                log_id: 1,
                file_name: "flight.ulg".into(),
                size_bytes: 10,
                num_logs: 1,
                last_log_num: 1
            }]
        }
    );
    for state in [
        RemoteLogDownloadState::Idle,
        RemoteLogDownloadState::Listing,
        RemoteLogDownloadState::Downloading,
        RemoteLogDownloadState::Retrying,
        RemoteLogDownloadState::Complete,
        RemoteLogDownloadState::Partial,
        RemoteLogDownloadState::Cancelled,
        RemoteLogDownloadState::Error,
    ] {
        event!(
            "session-remote-log-download-progress",
            vec![RemoteLogDownloadProgress {
                system_id: None,
                component_id: None,
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                log_id: 1,
                state,
                expected_size_bytes: 10,
                received_size_bytes: 5,
                missing_ranges: vec![ByteRange { start: 5, end: 10 }],
                local_path: Some("/flight.ulg".into()),
                message: Some("message".into()),
            }]
        );
    }
    for state in [
        RemoteLogDeleteState::Deleting,
        RemoteLogDeleteState::Refreshing,
        RemoteLogDeleteState::Complete,
        RemoteLogDeleteState::Partial,
        RemoteLogDeleteState::Error,
    ] {
        event!(
            "session-remote-log-delete-progress",
            vec![RemoteLogDeleteProgress {
                system_id: None,
                component_id: None,
                session_id: "s".into(),
                peer_id: Some("p".into()),
                peer_addr: Some("127.0.0.1:1".into()),
                state,
                total_count: 2,
                completed_count: 1,
                current_log_id: Some(2),
                deleted_log_ids: vec![1],
                failures: vec![RemoteLogDeleteFailure {
                    log_id: 2,
                    error_code: Some(3),
                    message: "failed".into()
                }],
                message: Some("message".into()),
            }]
        );
    }
    let transports = vec![
        TransportConfig::Serial {
            port: "COM1".into(),
            baud_rate: 115200,
        },
        TransportConfig::TcpClient {
            host: "localhost".into(),
            port: 14550,
        },
        TransportConfig::TcpServer {
            host: "0.0.0.0".into(),
            port: 14550,
        },
        TransportConfig::Udp {
            local_host: "0.0.0.0".into(),
            local_port: 14550,
            remote_host: Some("127.0.0.1".into()),
            remote_port: Some(14550),
        },
        TransportConfig::File {
            path: "/flight.ulg".into(),
            read_only: true,
        },
    ];
    let configs = transports
        .into_iter()
        .map(|transport| SessionConfig {
            id: "s".into(),
            name: "Session".into(),
            transport,
            parser: ParserConfig::Mavlink { options: None },
        })
        .collect::<Vec<_>>();
    let message_query = SessionMessageQueryResponse {
        message: DecodedMessage {
            session_id: "s".into(),
            peer_id: None,
            peer_addr: None,
            message_key: "sensor".into(),
            message_name: "sensor".into(),
            timestamp_ms: 1000,
            fields: vec![DecodedField::Number {
                key: "sensor.value".into(),
                value: 1.5,
                unit: None,
            }],
            meta: None,
        },
        record_index: 1,
        record_count: 3,
        timestamp_us: 1_000_001,
        first_timestamp_us: 1_000_000,
        last_timestamp_us: 1_000_003,
    };
    // Exercise the real wire decoder: handwritten enum fields hid a PX4 detection failure.
    let heartbeat = ::mavlink::dialects::ardupilotmega::MavMessage::HEARTBEAT(
        ::mavlink::dialects::ardupilotmega::HEARTBEAT_DATA {
            autopilot: ::mavlink::dialects::ardupilotmega::MavAutopilot::MAV_AUTOPILOT_PX4,
            mavtype: ::mavlink::dialects::ardupilotmega::MavType::MAV_TYPE_QUADROTOR,
            system_status: ::mavlink::dialects::ardupilotmega::MavState::MAV_STATE_STANDBY,
            base_mode: ::mavlink::dialects::ardupilotmega::MavModeFlag::empty(),
            ..Default::default()
        },
    );
    let mut wire = ::mavlink::MAVLinkV2MessageRaw::new();
    wire.serialize_message(
        ::mavlink::MavHeader {
            system_id: 7,
            component_id: 1,
            sequence: 1,
        },
        &heartbeat,
    );
    let mut px4_heartbeat = crate::protocol::registry::create_parser("mavlink")
        .unwrap()
        .on_rx(
            &wire.as_slice()[..12 + wire.payload_length() as usize],
            1000,
        )
        .decoded_messages
        .remove(0);
    px4_heartbeat.session_id = "s".into();
    // The live parser stamps wall-clock receive time; fixtures must be repeatable.
    px4_heartbeat.timestamp_ms = 1000;
    let mut source = String::from("// Generated by Rust contract tests. Update with UPDATE_SESSION_CONTRACTS=1 cargo test typescript_session_contract.\nimport type { SessionConfig, ParserDescriptor, SessionMessageQueryResponse, DecodedMessage } from '@src/models/session';\nimport type { SessionEvent } from '@src/models/sessionEvents';\n\n");
    writeln!(
        source,
        "export const sessionEvents = {} satisfies SessionEvent[];",
        serde_json::to_string_pretty(&events).unwrap()
    )
    .unwrap();
    writeln!(
        source,
        "export const sessionConfigs = {} satisfies SessionConfig[];",
        serde_json::to_string_pretty(&configs).unwrap()
    )
    .unwrap();
    writeln!(
        source,
        "export const parserDescriptors = {} satisfies ParserDescriptor[];",
        serde_json::to_string_pretty(&crate::protocol::registry::list_parsers()).unwrap()
    )
    .unwrap();
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/frontend/fixtures/sessionContracts.generated.ts");
    writeln!(
        source,
        "export const messageResponse = {} satisfies SessionMessageQueryResponse;",
        serde_json::to_string_pretty(&message_query).unwrap()
    )
    .unwrap();
    writeln!(
        source,
        "export const px4Heartbeat = {} satisfies DecodedMessage;",
        serde_json::to_string_pretty(&px4_heartbeat).unwrap()
    )
    .unwrap();
    writeln!(
        source,
        "export const channelSampleFrames: number[][] = {};",
        serde_json::to_string(&sample_frames).unwrap()
    )
    .unwrap();
    if std::env::var_os("UPDATE_SESSION_CONTRACTS").is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &source).unwrap();
    }
    let saved = std::fs::read_to_string(path)
        .expect("Generate the contract fixture with UPDATE_SESSION_CONTRACTS=1");
    assert_eq!(
        saved, source,
        "Rust IPC changed: update the contract fixture and run frontend typecheck/tests"
    );
}

#[test]
fn log_snapshot_chunks_preserve_order_and_stay_under_the_delivery_limit() {
    use crate::session::types::{LogParameterSnapshot, LogParameterValue};
    let snapshot = LogParameterSnapshot {
        session_id: "s".into(),
        snapshot_id: "123".into(),
        timestamp_us: "1000000".into(),
        parameters: (1..600)
            .map(|id| LogParameterValue {
                name: format!("value.{id}"),
                parameter_id: id,
                protocol: "hammer",
                param_type: "HAMMER_PARAM_TYPE_7".into(),
                element_count: 4000,
                value_size: 4000,
                value: serde_json::json!(vec![255; 4000]),
                read_error: None,
            })
            .collect(),
    };
    let chunks = snapshot_chunks(&snapshot);
    assert!(chunks.len() > 2);
    let mut offset = 0;
    for chunk in chunks {
        assert_eq!(chunk.offset, offset);
        assert_eq!(chunk.total_count, 599);
        assert_eq!(chunk.parameters[0].parameter_id, (offset + 1) as u16);
        assert!(serde_json::to_vec(&chunk).unwrap().len() < 600 * 1024);
        offset += chunk.parameters.len();
    }
    assert_eq!(offset, 599);
}

fn capture_stream() -> (
    std::sync::Arc<SessionEventStream>,
    std::sync::Arc<std::sync::Mutex<Vec<InvokeResponseBody>>>,
) {
    let sent = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let stream = std::sync::Arc::new(SessionEventStream::default());
    let captured = sent.clone();
    stream.subscribe(Channel::new(move |body| {
        captured.lock().unwrap().push(body);
        Ok(())
    }));
    (stream, sent)
}

#[test]
fn samples_reach_the_frontend_as_binary_frames_ordered_with_status() {
    use crate::session::delivery::EventDelivery;
    use crate::session::sample_frame::tests::decode_frame;
    use crate::session::types::SessionStatus;

    let (stream, sent) = capture_stream();
    let delivery = std::sync::Arc::new(EventDelivery::default());
    let emitter = SessionEmitter::new(stream, "s".into(), 3, delivery.open(3));
    let peer = TransportPeer {
        id: "udp-1".into(),
        addr: "127.0.0.1:14550".into(),
    };
    let mut output = ProtocolOutput::new();
    output.channel_samples.push("alt", 1.0, 10.0);
    output.channel_samples.push("speed", 1.0, f64::NAN);
    output.channel_samples.push("alt", 2.0, 20.0);
    emit_protocol_output(&emitter, "s", Some(&peer), output);
    emit_session_status(&emitter, "s", SessionStatus::Ready, None);

    let sent = sent.lock().unwrap();
    assert_eq!(sent.len(), 2, "a NaN-only channel must not produce a frame");
    let InvokeResponseBody::Raw(frame) = &sent[0] else {
        panic!("samples must be a binary frame");
    };
    let frame = decode_frame(frame);
    assert_eq!((frame.session_id.as_str(), frame.generation), ("s", 3));
    assert_eq!(frame.peer_id.as_deref(), Some("udp-1"));
    assert_eq!(frame.peer_addr.as_deref(), Some("127.0.0.1:14550"));
    assert_eq!(
        frame.channels,
        vec![("peer:udp-1:alt".to_string(), vec![1.0, 10.0, 2.0, 20.0])]
    );
    let InvokeResponseBody::Json(status) = &sent[1] else {
        panic!("status must stay JSON");
    };
    let status: serde_json::Value = serde_json::from_str(status).unwrap();
    assert_eq!(status["name"], "session-status");
    assert_eq!(status["payload"]["status"], "ready");
    assert!(status.get("deliveryId").is_none());
}
