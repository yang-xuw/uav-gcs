use super::*;
use crate::session::types::ParserConfig;
use crate::session::worker::format_raw_frame_data;

#[test]
fn session_manager_create_and_remove() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "test-1".into(),
        name: "Test".into(),
        transport: crate::session::types::TransportConfig::TcpClient {
            host: "127.0.0.1".into(),
            port: 8080,
        },
        parser: crate::session::types::ParserConfig::Raw { options: None },
    };

    assert!(mgr.create_session(config).is_ok());
    // Duplicate should fail.
    let config2 = SessionConfig {
        id: "test-1".into(),
        name: "Test 2".into(),
        transport: crate::session::types::TransportConfig::TcpClient {
            host: "127.0.0.1".into(),
            port: 8081,
        },
        parser: crate::session::types::ParserConfig::Raw { options: None },
    };
    assert!(mgr.create_session(config2).is_err());

    assert!(mgr.remove_session("test-1").is_ok());
    assert!(mgr.remove_session("test-1").is_err());
}

#[test]
fn list_parsers_returns_entries() {
    let mgr = SessionManager::new();
    let parsers = mgr.list_parsers();
    assert!(parsers.iter().any(|p| p.id == "raw"));
    assert!(parsers.iter().any(|p| p.id == "mavlink"));
}

#[test]
fn file_transport_requires_hlog_parser() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "bad-file".into(),
        name: "Bad".into(),
        transport: TransportConfig::File {
            path: "/tmp/test.hlog".into(),
            read_only: true,
        },
        parser: ParserConfig::Raw { options: None },
    };
    assert!(mgr.create_session(config).is_err());
}

#[test]
fn hlog_parser_requires_file_transport() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "bad-hlog".into(),
        name: "Bad".into(),
        transport: TransportConfig::TcpClient {
            host: "127.0.0.1".into(),
            port: 8080,
        },
        parser: ParserConfig::Hlog { options: None },
    };
    assert!(mgr.create_session(config).is_err());
}

#[test]
fn hlg_parser_requires_read_only_file_transport() {
    let mgr = SessionManager::new();
    let file = TransportConfig::File {
        path: "/tmp/test.hlg".into(),
        read_only: true,
    };
    let parser = ParserConfig::Custom {
        id: "hlg".into(),
        options: None,
    };
    let config = SessionConfig {
        id: "hlg-file".into(),
        name: "HLG".into(),
        transport: file,
        parser,
    };
    assert!(mgr.create_session(config.clone()).is_ok());
    let mut writable = config.clone();
    writable.id = "writable-hlg".into();
    writable.transport = TransportConfig::File {
        path: "/tmp/test.hlg".into(),
        read_only: false,
    };
    assert!(mgr.create_session(writable).is_err());
    let mut live = config;
    live.id = "live-hlg".into();
    live.transport = TransportConfig::TcpClient {
        host: "127.0.0.1".into(),
        port: 8080,
    };
    assert!(mgr.create_session(live).is_err());
}

#[test]
fn file_transport_must_be_read_only() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "bad-file".into(),
        name: "Bad".into(),
        transport: TransportConfig::File {
            path: "/tmp/test.hlog".into(),
            read_only: false,
        },
        parser: ParserConfig::Hlog { options: None },
    };
    assert!(mgr.create_session(config).is_err());
}

#[test]
fn valid_file_hlog_session() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "good-file".into(),
        name: "Good".into(),
        transport: TransportConfig::File {
            path: "/tmp/test.hlog".into(),
            read_only: true,
        },
        parser: ParserConfig::Hlog { options: None },
    };
    assert!(mgr.create_session(config).is_ok());
}

#[test]
fn file_sessions_reject_tx() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "good-file".into(),
        name: "Good".into(),
        transport: TransportConfig::File {
            path: "/tmp/test.hlog".into(),
            read_only: true,
        },
        parser: ParserConfig::Hlog { options: None },
    };
    assert!(mgr.create_session(config).is_ok());

    let err = mgr
        .send_session_bytes("good-file", vec![0x01, 0x02], None)
        .unwrap_err();
    assert!(err.contains("read-only"));
}

#[test]
fn console_output_on_a_peer_transport_requires_an_address_even_before_peer_discovery() {
    let mgr = SessionManager::new();
    mgr.create_session(SessionConfig {
        id: "console".into(),
        name: "Console".into(),
        transport: TransportConfig::TcpServer {
            host: "127.0.0.1".into(),
            port: 14450,
        },
        parser: ParserConfig::Raw { options: None },
    })
    .unwrap();
    for command in ["console.write", "console.repeat.start"] {
        let error = mgr
            .start_session_protocol_command(ProtocolCommandRequest {
                session_id: "console".into(),
                generation: Some(1),
                peer_id: None,
                command_id: command.into(),
                payload: None,
            })
            .unwrap_err();
        assert!(error.contains("explicit connected peer"));
    }
}

#[test]
fn cleanup_worker_slot_removes_matching_worker() {
    let active_tx = Arc::new(Mutex::new(HashMap::new()));
    let (tx, _rx) = mpsc::sync_channel(64);
    active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 7,
            tx,
            ready: false,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );

    cleanup_worker_slot(&active_tx, "session-1", 7);

    assert!(active_tx.lock().unwrap().is_empty());
}

#[test]
fn cleanup_worker_slot_keeps_newer_worker() {
    let active_tx = Arc::new(Mutex::new(HashMap::new()));
    let (tx, _rx) = mpsc::sync_channel(64);
    active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 8,
            tx,
            ready: false,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );

    cleanup_worker_slot(&active_tx, "session-1", 7);

    let active = active_tx.lock().unwrap();
    assert_eq!(active.len(), 1);
    assert_eq!(active.get("session-1").unwrap().worker_id, 8);
}

#[test]
fn cleanup_worker_slot_notifies_disconnect_waiters() {
    let active_tx = Arc::new(Mutex::new(HashMap::new()));
    let (tx, _rx) = mpsc::sync_channel(64);
    let (waiter_tx, waiter_rx) = oneshot::channel();
    active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 7,
            tx,
            ready: true,
            disconnect_requested: true,
            stop_waiters: vec![waiter_tx],
        },
    );

    cleanup_worker_slot(&active_tx, "session-1", 7);

    assert!(waiter_rx.blocking_recv().is_ok());
}

#[test]
fn disconnect_request_keeps_worker_slot_until_cleanup() {
    let mgr = SessionManager::new();
    let (tx, rx) = mpsc::sync_channel(64);
    mgr.active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 7,
            tx,
            ready: true,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );

    let stopped = mgr.start_disconnect_session("session-1").unwrap();

    assert!(matches!(rx.recv().unwrap(), WorkerCommand::Disconnect));
    assert!(mgr.active_tx.lock().unwrap().contains_key("session-1"));
    assert!(
        mgr.active_tx
            .lock()
            .unwrap()
            .get("session-1")
            .unwrap()
            .disconnect_requested
    );

    cleanup_worker_slot(&mgr.active_tx, "session-1", 7);
    assert!(stopped.blocking_recv().is_ok());
}

#[test]
fn starting_worker_rejects_tx_until_ready() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "session-1".into(),
        name: "Starting".into(),
        transport: TransportConfig::TcpServer {
            host: "127.0.0.1".into(),
            port: 8080,
        },
        parser: ParserConfig::Raw { options: None },
    };
    mgr.create_session(config).unwrap();
    let (tx, _rx) = mpsc::sync_channel(64);
    mgr.active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 7,
            tx,
            ready: false,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );

    let error = mgr
        .send_session_bytes("session-1", vec![1], None)
        .expect_err("TX should be blocked during startup");

    assert!(error.contains("still connecting"));
}

#[test]
fn active_session_cannot_be_updated_or_removed() {
    let mgr = SessionManager::new();
    let config = SessionConfig {
        id: "session-1".into(),
        name: "Active".into(),
        transport: TransportConfig::TcpServer {
            host: "127.0.0.1".into(),
            port: 8080,
        },
        parser: ParserConfig::Raw { options: None },
    };
    mgr.create_session(config.clone()).unwrap();
    let (tx, _rx) = mpsc::sync_channel(64);
    mgr.active_tx.lock().unwrap().insert(
        "session-1".into(),
        ActiveWorkerHandle {
            flow: Arc::new(EventDelivery::default()).open(1),
            worker_id: 7,
            tx,
            ready: true,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );

    assert!(mgr.update_session(config).is_err());
    assert!(mgr.remove_session("session-1").is_err());
}

#[test]
fn raw_frame_data_is_not_truncated() {
    let data = vec![b'a'; 512];

    let (text, hex) = format_raw_frame_data(&data);

    assert_eq!(text.len(), data.len());
    assert_eq!(hex.split(' ').count(), data.len());
    assert!(hex.ends_with("61"));
}

#[test]
fn a_full_command_queue_rejects_work_but_disconnect_still_cancels() {
    let manager = SessionManager::new();
    let config = SessionConfig {
        id: "bounded".into(),
        name: "bounded".into(),
        transport: TransportConfig::TcpClient {
            host: "127.0.0.1".into(),
            port: 1,
        },
        parser: crate::session::types::ParserConfig::Raw { options: None },
    };
    manager.create_session(config).unwrap();
    let (tx, _rx) = mpsc::sync_channel(1);
    let flow = manager.delivery.open(1);
    manager.active_tx.lock().unwrap().insert(
        "bounded".into(),
        ActiveWorkerHandle {
            worker_id: 1,
            tx,
            flow: flow.clone(),
            ready: true,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );
    assert!(manager
        .send_session_bytes("bounded", vec![1], Some(0))
        .unwrap_err()
        .contains("previous connection"));
    assert!(manager
        .start_session_repeat_send("bounded", vec![1], 2, 100, 7, Some(0))
        .unwrap_err()
        .contains("previous connection"));
    manager
        .send_session_bytes("bounded", vec![1], Some(1))
        .unwrap();
    assert!(manager
        .send_session_bytes("bounded", vec![2], None)
        .unwrap_err()
        .contains("queue is full"));
    assert!(manager
        .send_session_bytes("bounded", vec![0; 256 * 1024 + 1], None)
        .unwrap_err()
        .contains("256 KiB"));
    let _ = manager.start_disconnect_session("bounded").unwrap();
    assert!(flow.stopped());
    assert!(
        manager
            .active_tx
            .lock()
            .unwrap()
            .get("bounded")
            .unwrap()
            .disconnect_requested
    );
}

#[test]
fn protocol_command_from_an_old_connection_cannot_reach_a_new_worker() {
    let manager = SessionManager::new();
    manager
        .create_session(SessionConfig {
            id: "shell".into(),
            name: "shell".into(),
            transport: TransportConfig::TcpClient {
                host: "127.0.0.1".into(),
                port: 1,
            },
            parser: ParserConfig::Mavlink { options: None },
        })
        .unwrap();
    let (tx, rx) = mpsc::sync_channel(4);
    manager.active_tx.lock().unwrap().insert(
        "shell".into(),
        ActiveWorkerHandle {
            worker_id: 9,
            tx,
            flow: manager.delivery.open(9),
            ready: true,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );
    let mut request = ProtocolCommandRequest {
        session_id: "shell".into(),
        generation: Some(8),
        peer_id: None,
        command_id: "mavlink.shell.open".into(),
        payload: None,
    };
    assert!(manager
        .start_session_protocol_command(request.clone())
        .unwrap_err()
        .contains("previous connection"));
    assert!(rx.try_recv().is_err());
    request.generation = Some(9);
    let _reply = manager.start_session_protocol_command(request).unwrap();
    assert!(matches!(
        rx.try_recv(),
        Ok(WorkerCommand::SendProtocolCommand { .. })
    ));
}

#[test]
fn history_query_is_scoped_to_an_open_file_and_its_current_generation() {
    let manager = SessionManager::new();
    manager
        .create_session(SessionConfig {
            id: "log".into(),
            name: "log".into(),
            transport: TransportConfig::File {
                path: "/tmp/test.hlog".into(),
                read_only: true,
            },
            parser: ParserConfig::Hlog { options: None },
        })
        .unwrap();
    let (tx, rx) = mpsc::sync_channel(4);
    manager.active_tx.lock().unwrap().insert(
        "log".into(),
        ActiveWorkerHandle {
            worker_id: 9,
            tx,
            flow: manager.delivery.open(9),
            ready: true,
            disconnect_requested: false,
            stop_waiters: Vec::new(),
        },
    );
    let mut request = SessionMessageQueryRequest {
        session_id: "log".into(),
        generation: 8,
        message_key: "hlog.sensor".into(),
        record_index: None,
        timestamp_us: Some(1_000_001),
    };
    assert!(manager
        .start_session_message_query(request.clone())
        .unwrap_err()
        .contains("previous connection"));
    assert!(rx.try_recv().is_err());
    request.generation = 9;
    let _reply = manager.start_session_message_query(request).unwrap();
    assert!(matches!(
        rx.try_recv(),
        Ok(WorkerCommand::QueryMessage { .. })
    ));
    let _ = manager.start_disconnect_session("log").unwrap();
    let request = SessionMessageQueryRequest {
        session_id: "log".into(),
        generation: 9,
        message_key: "hlog.sensor".into(),
        record_index: Some(0),
        timestamp_us: None,
    };
    assert!(manager
        .start_session_message_query(request)
        .unwrap_err()
        .contains("disconnecting"));
}
