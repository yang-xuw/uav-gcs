use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::protocol::registry;
use crate::protocol::{ProtocolAdapter, ProtocolOutput};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedMessage, LogLevel, MavlinkAutopilotVersionEvent,
    MavlinkParameterValueEvent, ParserConfig, ParserDescriptor, ProtocolCommandRequest,
    RawDirection, RawFrameEvent, RemoteLogDeleteProgress, RemoteLogDownloadProgress,
    RemoteLogEntry, RepeatSendStatus, SessionConfig, SessionLogEntry, SessionPeerInfo,
    SessionPeerSnapshotEvent, SessionPlotQueryRequest, SessionPlotQueryResponse,
    SessionRepeatSendEvent, SessionStatus, SessionStatusEvent, TransportConfig,
};
use crate::transport::{TransportPeer, TransportReadEvent, TransportWriteTarget};

const REPEAT_SEND_MAX_COUNT: u64 = 100_000;
const REPEAT_SEND_MAX_INTERVAL_MS: u64 = 100_000;
const REPEAT_SEND_PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const WORKER_IDLE_SLEEP: Duration = Duration::from_millis(5);
const MAX_REPEAT_SEND_CATCH_UP_PER_LOOP: usize = 32;
const PEER_SNAPSHOT_MIN_INTERVAL: Duration = Duration::from_millis(250);
const RAW_FRAME_EMIT_INTERVAL: Duration = Duration::from_millis(50);
const RAW_FRAME_BATCH_LIMIT: usize = 512;
const CHANNEL_SAMPLE_EMIT_BATCH_LIMIT: usize = 5000;
const DOCUMENTS_APP_DIR_NAME: &str = "uav-gcs";

// ---------------------------------------------------------------------------
// Session manager
// ---------------------------------------------------------------------------

pub struct SessionManager {
    sessions: Mutex<HashMap<String, SessionDef>>,
    /// Per-session command senders for active workers.
    active_tx: Arc<Mutex<HashMap<String, ActiveWorkerHandle>>>,
    next_worker_id: AtomicU64,
}

struct SessionDef {
    config: SessionConfig,
}

struct ActiveWorkerHandle {
    worker_id: u64,
    tx: mpsc::Sender<WorkerCommand>,
    ready: bool,
    disconnect_requested: bool,
    stop_waiters: Vec<oneshot::Sender<()>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            active_tx: Arc::new(Mutex::new(HashMap::new())),
            next_worker_id: AtomicU64::new(1),
        }
    }

    // -- Parser listing -----------------------------------------------------

    pub fn list_parsers(&self) -> Vec<ParserDescriptor> {
        registry::list_parsers()
    }

    // -- Session CRUD -------------------------------------------------------

    pub fn create_session(&self, config: SessionConfig) -> Result<(), String> {
        validate_session_config(&config)?;
        let id = config.id.clone();
        let mut sessions = self.sessions.lock().unwrap();
        if sessions.contains_key(&id) {
            return Err(format!("Session {} already exists", id));
        }
        sessions.insert(id, SessionDef { config });
        Ok(())
    }

    pub fn update_session(&self, config: SessionConfig) -> Result<(), String> {
        validate_session_config(&config)?;
        let id = config.id.clone();
        if self.active_tx.lock().unwrap().contains_key(&id) {
            return Err(format!(
                "Session {} must be disconnected before it can be updated",
                id
            ));
        }
        let mut sessions = self.sessions.lock().unwrap();
        if !sessions.contains_key(&id) {
            return Err(format!("Session {} not found", id));
        }
        sessions.insert(id, SessionDef { config });
        Ok(())
    }

    pub fn remove_session(&self, session_id: &str) -> Result<(), String> {
        if self.active_tx.lock().unwrap().contains_key(session_id) {
            return Err(format!(
                "Session {} must finish disconnecting before it can be removed",
                session_id
            ));
        }

        let mut sessions = self.sessions.lock().unwrap();
        sessions
            .remove(session_id)
            .map(|_| ())
            .ok_or_else(|| format!("Session {} not found", session_id))
    }

    // -- Connect / Disconnect -----------------------------------------------

    pub fn start_connect_session(
        &self,
        session_id: &str,
        app_handle: AppHandle,
    ) -> Result<oneshot::Receiver<Result<(), String>>, String> {
        let config = {
            let sessions = self.sessions.lock().unwrap();
            sessions
                .get(session_id)
                .map(|def| def.config.clone())
                .ok_or_else(|| format!("Session {} not found", session_id))?
        };

        // Ensure not already connected.
        {
            let active = self.active_tx.lock().unwrap();
            if let Some(handle) = active.get(session_id) {
                return Err(if handle.disconnect_requested {
                    format!("Session {} is still disconnecting", session_id)
                } else if handle.ready {
                    format!("Session {} is already connected", session_id)
                } else {
                    format!("Session {} is already connecting", session_id)
                });
            }
        }

        let is_file = matches!(config.transport, TransportConfig::File { .. });
        let sid = session_id.to_string();
        let worker_id = self.next_worker_id.fetch_add(1, Ordering::Relaxed);

        let _ = app_handle.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: if is_file {
                    SessionStatus::Loading
                } else {
                    SessionStatus::Connecting
                },
                message: None,
            },
        );

        let (tx, rx) = mpsc::channel::<WorkerCommand>();
        let (startup_tx, startup_rx) = oneshot::channel::<Result<(), String>>();
        {
            let mut active = self.active_tx.lock().unwrap();
            active.insert(
                sid.clone(),
                ActiveWorkerHandle {
                    worker_id,
                    tx,
                    ready: false,
                    disconnect_requested: false,
                    stop_waiters: Vec::new(),
                },
            );
        }

        let sid_clone = sid.clone();
        let active_tx = Arc::clone(&self.active_tx);
        let config_for_worker = config.clone();
        let app_for_worker = app_handle.clone();

        std::thread::spawn(move || {
            let mut startup_tx = Some(startup_tx);
            let transport = match crate::transport::open_transport(&config_for_worker.transport) {
                Ok(transport) => transport,
                Err(error) => {
                    let cancelled = consume_startup_commands(&rx);
                    let startup_error = if cancelled {
                        "Connection cancelled".to_string()
                    } else {
                        error.clone()
                    };
                    emit_session_status(
                        &app_for_worker,
                        &sid_clone,
                        if cancelled {
                            SessionStatus::Idle
                        } else {
                            SessionStatus::Error
                        },
                        if cancelled { None } else { Some(error) },
                    );
                    cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                    if let Some(sender) = startup_tx.take() {
                        let _ = sender.send(Err(startup_error));
                    }
                    return;
                }
            };

            let parser_id = match &config_for_worker.parser {
                crate::session::types::ParserConfig::Raw { .. } => "raw",
                crate::session::types::ParserConfig::Terminal => "terminal",
                crate::session::types::ParserConfig::Mavlink { .. } => "mavlink",
                crate::session::types::ParserConfig::Hlog { .. } => "hlog",
                crate::session::types::ParserConfig::Custom { id, .. } => id.as_str(),
            }
            .to_string();

            let mut parser = match registry::create_parser(&parser_id) {
                Ok(parser) => parser,
                Err(error) => {
                    emit_session_status(
                        &app_for_worker,
                        &sid_clone,
                        SessionStatus::Error,
                        Some(error.clone()),
                    );
                    cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                    if let Some(sender) = startup_tx.take() {
                        let _ = sender.send(Err(error));
                    }
                    return;
                }
            };

            if let TransportConfig::File { path, .. } = &config_for_worker.transport {
                parser.set_source_path(PathBuf::from(path));
            }

            let download_root = if parser_id == "mavlink" {
                Some(crate::session::manager::make_download_dir(&app_for_worker))
            } else {
                None
            };

            if let Some(dl_dir) = &download_root {
                parser.set_download_root(dl_dir.clone());
            }

            if consume_startup_commands(&rx) {
                emit_session_status(&app_for_worker, &sid_clone, SessionStatus::Idle, None);
                cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Err("Connection cancelled".into()));
                }
                return;
            }

            if !is_file {
                if let Err(error) = parser.on_connect() {
                    let message = format!("Parser startup failed: {}", error);
                    emit_session_status(
                        &app_for_worker,
                        &sid_clone,
                        SessionStatus::Error,
                        Some(message.clone()),
                    );
                    cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                    if let Some(sender) = startup_tx.take() {
                        let _ = sender.send(Err(message));
                    }
                    return;
                }
            }

            if consume_startup_commands(&rx) {
                if !is_file {
                    parser.on_disconnect();
                }
                emit_session_status(&app_for_worker, &sid_clone, SessionStatus::Idle, None);
                cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Err("Connection cancelled".into()));
                }
                return;
            }

            if !mark_worker_ready(&active_tx, &sid_clone, worker_id) {
                if !is_file {
                    parser.on_disconnect();
                }
                emit_session_status(&app_for_worker, &sid_clone, SessionStatus::Idle, None);
                cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Err("Connection cancelled".into()));
                }
                return;
            }

            if is_file {
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Ok(()));
                }
                SessionWorker::run_file_session(
                    sid_clone.clone(),
                    app_for_worker,
                    transport,
                    parser,
                    rx,
                );
            } else {
                emit_session_status(&app_for_worker, &sid_clone, SessionStatus::Connected, None);
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Ok(()));
                }
                SessionWorker::run(
                    sid_clone.clone(),
                    app_for_worker,
                    transport,
                    parser,
                    parser_id,
                    download_root,
                    rx,
                );
            }

            cleanup_worker_slot(&active_tx, &sid_clone, worker_id);
        });

        Ok(startup_rx)
    }

    pub fn start_disconnect_session(
        &self,
        session_id: &str,
    ) -> Result<oneshot::Receiver<()>, String> {
        let (waiter_tx, waiter_rx) = oneshot::channel();
        let mut active = self.active_tx.lock().unwrap();
        let Some(handle) = active.get_mut(session_id) else {
            let _ = waiter_tx.send(());
            return Ok(waiter_rx);
        };

        handle.stop_waiters.push(waiter_tx);
        if handle.disconnect_requested {
            return Ok(waiter_rx);
        }

        handle.disconnect_requested = true;
        if handle.tx.send(WorkerCommand::Disconnect).is_err() {
            if let Some(handle) = active.remove(session_id) {
                notify_stop_waiters(handle);
            }
        }
        Ok(waiter_rx)
    }

    // -- Send ---------------------------------------------------------------

    pub fn send_session_bytes(&self, session_id: &str, bytes: Vec<u8>) -> Result<(), String> {
        self.ensure_tx_allowed(session_id)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, session_id)?;
        handle
            .tx
            .send(WorkerCommand::SendBytes(bytes))
            .map_err(|_| format!("Session {} worker is gone", session_id))
    }

    pub fn start_session_repeat_send(
        &self,
        session_id: &str,
        bytes: Vec<u8>,
        count: u64,
        interval_ms: u64,
        run_id: u64,
    ) -> Result<(), String> {
        self.ensure_tx_allowed(session_id)?;
        if bytes.is_empty() {
            return Err("Repeat send payload is empty".into());
        }

        let interval_ms = interval_ms.clamp(1, REPEAT_SEND_MAX_INTERVAL_MS);
        let total = if count == 0 {
            None
        } else {
            Some(count.clamp(1, REPEAT_SEND_MAX_COUNT))
        };

        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, session_id)?;
        handle
            .tx
            .send(WorkerCommand::StartRepeatSend {
                data: bytes,
                total,
                interval: Duration::from_millis(interval_ms),
                run_id,
            })
            .map_err(|_| format!("Session {} worker is gone", session_id))
    }

    pub fn stop_session_repeat_send(&self, session_id: &str, run_id: u64) -> Result<(), String> {
        self.ensure_tx_allowed(session_id)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, session_id)?;
        handle
            .tx
            .send(WorkerCommand::StopRepeatSend { run_id })
            .map_err(|_| format!("Session {} worker is gone", session_id))
    }

    pub fn send_session_protocol_command(
        &self,
        request: ProtocolCommandRequest,
    ) -> Result<(), String> {
        let session_id = request.session_id.clone();
        self.ensure_tx_allowed(&session_id)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(&session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, &session_id)?;
        let (reply_tx, reply_rx) = mpsc::channel();
        handle
            .tx
            .send(WorkerCommand::SendProtocolCommand { request, reply_tx })
            .map_err(|_| format!("Session {} worker is gone", session_id))?;

        match reply_rx.recv_timeout(Duration::from_secs(2)) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(format!(
                "Session {} protocol command timed out in worker",
                session_id
            )),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(format!(
                "Session {} worker stopped before handling command",
                session_id
            )),
        }
    }

    pub fn start_session_plot_query(
        &self,
        request: SessionPlotQueryRequest,
    ) -> Result<oneshot::Receiver<Result<SessionPlotQueryResponse, String>>, String> {
        let session_id = request.session_id.clone();
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(&session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, &session_id)?;

        let (reply_tx, reply_rx) = oneshot::channel();
        handle
            .tx
            .send(WorkerCommand::QueryPlotData { request, reply_tx })
            .map_err(|_| format!("Session {} worker is gone", session_id))?;
        Ok(reply_rx)
    }

    pub fn send_session_text(&self, session_id: &str, text: &str) -> Result<(), String> {
        let bytes = text.as_bytes().to_vec();
        self.send_session_bytes(session_id, bytes)
    }

    pub fn send_session_hex(&self, session_id: &str, hex: &str) -> Result<(), String> {
        let hex = hex.replace([' ', '\n', '\r'], "");
        if hex.len() % 2 != 0 {
            return Err("Hex string must have even length".into());
        }
        let bytes: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| {
                u8::from_str_radix(&hex[i..i + 2], 16)
                    .map_err(|e| format!("Invalid hex at position {}: {}", i, e))
            })
            .collect::<Result<_, _>>()?;
        self.send_session_bytes(session_id, bytes)
    }

    fn ensure_tx_allowed(&self, session_id: &str) -> Result<(), String> {
        let sessions = self.sessions.lock().unwrap();
        let config = sessions
            .get(session_id)
            .map(|def| &def.config)
            .ok_or_else(|| format!("Session {} not found", session_id))?;
        if matches!(config.transport, TransportConfig::File { .. }) {
            return Err(format!(
                "Session {} is read-only and does not support TX",
                session_id
            ));
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Worker commands
// ---------------------------------------------------------------------------

enum WorkerCommand {
    SendBytes(Vec<u8>),
    StartRepeatSend {
        data: Vec<u8>,
        total: Option<u64>,
        interval: Duration,
        run_id: u64,
    },
    StopRepeatSend {
        run_id: u64,
    },
    SendProtocolCommand {
        request: ProtocolCommandRequest,
        reply_tx: mpsc::Sender<Result<(), String>>,
    },
    QueryPlotData {
        request: SessionPlotQueryRequest,
        reply_tx: oneshot::Sender<Result<SessionPlotQueryResponse, String>>,
    },
    Disconnect,
}

// ---------------------------------------------------------------------------
// Session worker
// ---------------------------------------------------------------------------

struct SessionWorker {
    session_id: String,
    app_handle: AppHandle,
    transport: Box<dyn crate::transport::Transport>,
    parser: Box<dyn ProtocolAdapter>,
    parser_id: String,
    download_root: Option<PathBuf>,
    peer_parsers: HashMap<String, Box<dyn ProtocolAdapter>>,
    peers: HashMap<String, WorkerPeerState>,
    cmd_rx: mpsc::Receiver<WorkerCommand>,
    running: bool,
    frame_id_counter: u64,
    pending_raw_frames: Vec<RawFrameEvent>,
    last_raw_frame_emit: Instant,
    repeat_send: Option<RepeatSendState>,
    last_peer_snapshot_emit: Instant,
    failed: bool,
}

#[derive(Debug, Clone)]
struct WorkerPeerState {
    info: TransportPeer,
    connected: bool,
    connected_at_ms: u64,
    disconnected_at_ms: Option<u64>,
    rx_bytes: u64,
    tx_bytes: u64,
    last_rx_ms: Option<u64>,
    last_tx_ms: Option<u64>,
}

impl WorkerPeerState {
    fn connected(info: TransportPeer, timestamp_ms: u64) -> Self {
        Self {
            info,
            connected: true,
            connected_at_ms: timestamp_ms,
            disconnected_at_ms: None,
            rx_bytes: 0,
            tx_bytes: 0,
            last_rx_ms: None,
            last_tx_ms: None,
        }
    }

    fn to_event(&self) -> SessionPeerInfo {
        SessionPeerInfo {
            peer_id: self.info.id.clone(),
            peer_addr: self.info.addr.clone(),
            connected: self.connected,
            connected_at_ms: self.connected_at_ms,
            disconnected_at_ms: self.disconnected_at_ms,
            rx_bytes: self.rx_bytes,
            tx_bytes: self.tx_bytes,
            last_rx_ms: self.last_rx_ms,
            last_tx_ms: self.last_tx_ms,
        }
    }
}

struct RepeatSendState {
    run_id: u64,
    data: Vec<u8>,
    total: Option<u64>,
    interval: Duration,
    sent: u64,
    next_due: Instant,
    last_progress_emit: Instant,
}

impl SessionWorker {
    fn run(
        session_id: String,
        app_handle: AppHandle,
        transport: Box<dyn crate::transport::Transport>,
        parser: Box<dyn ProtocolAdapter>,
        parser_id: String,
        download_root: Option<PathBuf>,
        cmd_rx: mpsc::Receiver<WorkerCommand>,
    ) {
        let mut worker = SessionWorker {
            session_id,
            app_handle,
            transport,
            parser,
            parser_id,
            download_root,
            peer_parsers: HashMap::new(),
            peers: HashMap::new(),
            cmd_rx,
            running: false,
            frame_id_counter: 0,
            pending_raw_frames: Vec::with_capacity(RAW_FRAME_BATCH_LIMIT),
            last_raw_frame_emit: Instant::now(),
            repeat_send: None,
            last_peer_snapshot_emit: Instant::now() - PEER_SNAPSHOT_MIN_INTERVAL,
            failed: false,
        };

        worker.running = true;

        // Main loop.
        let mut rx_buf = vec![0u8; 4096];

        while worker.running {
            // Process commands.
            while let Ok(cmd) = worker.cmd_rx.try_recv() {
                match cmd {
                    WorkerCommand::SendBytes(data) => {
                        if let Err(e) = worker.handle_tx_bytes(&data) {
                            worker.emit_log(LogLevel::Error, format!("TX write error: {}", e));
                        }
                    }
                    WorkerCommand::StartRepeatSend {
                        data,
                        total,
                        interval,
                        run_id,
                    } => {
                        worker.start_repeat_send(data, total, interval, run_id);
                    }
                    WorkerCommand::StopRepeatSend { run_id } => {
                        worker.stop_repeat_send(run_id);
                    }
                    WorkerCommand::SendProtocolCommand { request, reply_tx } => {
                        let result = worker.handle_tx_protocol_command(request);
                        let _ = reply_tx.send(result);
                    }
                    WorkerCommand::QueryPlotData { request, reply_tx } => {
                        let _ = reply_tx.send(worker.parser.query_plot_data(&request));
                    }
                    WorkerCommand::Disconnect => {
                        worker.running = false;
                        break;
                    }
                }
            }

            worker.process_repeat_send_due(Instant::now());

            // Give parsers a regular idle tick for timeout-driven work.
            worker.process_parser_idle(now_millis());

            // Read from transport.
            match worker.transport.read_event(&mut rx_buf) {
                Ok(TransportReadEvent::NoData) => {
                    worker.flush_raw_frames();
                    worker.sleep_until_next_activity();
                }
                Ok(TransportReadEvent::PeerConnected(peer)) => {
                    worker.handle_peer_connected(peer);
                }
                Ok(TransportReadEvent::PeerDisconnected(peer)) => {
                    worker.handle_peer_disconnected(&peer);
                }
                Ok(TransportReadEvent::Data { len, peer }) => {
                    let ts = now_millis();
                    let data = &rx_buf[..len];

                    // Emit raw RX frame preview.
                    worker.emit_raw_frame(RawDirection::Rx, data, ts, peer.as_ref());

                    // Feed to protocol adapter.
                    worker.process_rx_for_peer(data, ts, peer.as_ref());
                }
                Err(e) => {
                    let kind = e.kind();
                    if kind == std::io::ErrorKind::WouldBlock
                        || kind == std::io::ErrorKind::TimedOut
                    {
                        worker.flush_raw_frames();
                        worker.sleep_until_next_activity();
                    } else {
                        worker.emit_status(
                            SessionStatus::Error,
                            Some(format!("Transport read error: {}", e)),
                        );
                        worker.emit_log(LogLevel::Error, format!("Transport read error: {}", e));
                        worker.failed = true;
                        worker.running = false;
                    }
                }
            }
        }

        // Cleanup.
        worker.flush_raw_frames();
        worker.parser.on_disconnect();
        for parser in worker.peer_parsers.values_mut() {
            parser.on_disconnect();
        }
        worker.mark_all_peers_disconnected(now_millis());
        if !worker.failed {
            worker.emit_status(SessionStatus::Disconnecting, None);
            let _ = worker.app_handle.emit(
                "session-status",
                SessionStatusEvent {
                    session_id: worker.session_id.clone(),
                    status: SessionStatus::Idle,
                    message: None,
                },
            );
        }
    }

    /// Finite-source file session: parse file bytes, finalize at EOF, stay
    /// in ready state until the user disconnects.
    fn run_file_session(
        session_id: String,
        app_handle: AppHandle,
        mut transport: Box<dyn crate::transport::Transport>,
        mut parser: Box<dyn ProtocolAdapter>,
        cmd_rx: mpsc::Receiver<WorkerCommand>,
    ) {
        let sid = session_id;
        let mut rx_buf = vec![0u8; 65536];

        // Read file bytes in chunks, feed to parser.  The parser limits how
        // many records it processes per call so that Tauri event JSON stays
        // small.  After each read we also drain any remaining buffered records
        // using empty-input calls so we don't stall between file reads.
        loop {
            let n = match transport.read(&mut rx_buf) {
                Ok(0) => break, // EOF
                Ok(n) => n,
                Err(e) => {
                    let _ = app_handle.emit(
                        "session-status",
                        SessionStatusEvent {
                            session_id: sid.clone(),
                            status: SessionStatus::Error,
                            message: Some(format!("File read error: {}", e)),
                        },
                    );
                    return;
                }
            };

            let output = parser.on_rx(&rx_buf[..n], 0);
            emit_output_for(&sid, &app_handle, output);

            // Drain any remaining buffered records without waiting for more
            // file I/O.  Each on_rx with empty input processes up to
            // MAX_RECORDS_PER_ON_RX buffered records.
            loop {
                let drain_output = parser.on_rx(&[], 0);
                let is_empty = drain_output.is_empty();
                if !is_empty {
                    emit_output_for(&sid, &app_handle, drain_output);
                }
                if is_empty && !parser.has_pending_input() {
                    break;
                }
            }
        }

        // EOF — finalize parser.
        match parser.on_input_closed() {
            Ok(close_output) => {
                emit_output_for(&sid, &app_handle, close_output.output);
                let completeness_msg = match close_output.completeness {
                    crate::protocol::InputCompleteness::Complete => "complete",
                    crate::protocol::InputCompleteness::Partial => "partial",
                };
                let _ = app_handle.emit(
                    "session-status",
                    SessionStatusEvent {
                        session_id: sid.clone(),
                        status: SessionStatus::Ready,
                        message: Some(completeness_msg.to_string()),
                    },
                );
            }
            Err(e) => {
                let _ = app_handle.emit(
                    "session-status",
                    SessionStatusEvent {
                        session_id: sid.clone(),
                        status: SessionStatus::Error,
                        message: Some(e),
                    },
                );
                return;
            }
        }

        // Serve indexed plot queries while the finite source remains open.
        for cmd in cmd_rx {
            match cmd {
                WorkerCommand::QueryPlotData { request, reply_tx } => {
                    let _ = reply_tx.send(parser.query_plot_data(&request));
                }
                WorkerCommand::SendProtocolCommand { reply_tx, .. } => {
                    let _ = reply_tx.send(Err("File sessions do not support protocol TX".into()));
                }
                WorkerCommand::Disconnect => break,
                WorkerCommand::SendBytes(_)
                | WorkerCommand::StartRepeatSend { .. }
                | WorkerCommand::StopRepeatSend { .. } => {}
            }
        }

        parser.on_disconnect();
        let _ = app_handle.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: SessionStatus::Disconnecting,
                message: None,
            },
        );
        let _ = app_handle.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: SessionStatus::Idle,
                message: None,
            },
        );
    }

    fn create_peer_parser(&self, _peer_id: &str) -> Result<Box<dyn ProtocolAdapter>, String> {
        let mut parser = registry::create_parser(&self.parser_id)?;
        if let Some(root) = &self.download_root {
            parser.set_download_root(root.clone());
        }
        parser.on_connect()?;
        Ok(parser)
    }

    fn handle_peer_connected(&mut self, peer: TransportPeer) {
        let ts = now_millis();
        self.peers.insert(
            peer.id.clone(),
            WorkerPeerState::connected(peer.clone(), ts),
        );

        match self.create_peer_parser(&peer.id) {
            Ok(parser) => {
                self.peer_parsers.insert(peer.id.clone(), parser);
            }
            Err(error) => {
                self.emit_log_for_peer(
                    LogLevel::Error,
                    format!("Parser creation failed for {}: {}", peer.id, error),
                    Some(&peer),
                );
            }
        }

        self.emit_log_for_peer(
            LogLevel::Info,
            format!("TCP client connected: {} ({})", peer.id, peer.addr),
            Some(&peer),
        );
        self.emit_peer_snapshot(true);
    }

    fn handle_peer_disconnected(&mut self, peer: &TransportPeer) {
        let ts = now_millis();
        if let Some(parser) = self.peer_parsers.get_mut(&peer.id) {
            parser.on_disconnect();
        }
        self.peer_parsers.remove(&peer.id);

        if let Some(state) = self.peers.get_mut(&peer.id) {
            state.connected = false;
            state.disconnected_at_ms = Some(ts);
        } else {
            let mut state = WorkerPeerState::connected(peer.clone(), ts);
            state.connected = false;
            state.disconnected_at_ms = Some(ts);
            self.peers.insert(peer.id.clone(), state);
        }

        self.emit_log_for_peer(
            LogLevel::Info,
            format!("TCP client disconnected: {} ({})", peer.id, peer.addr),
            Some(peer),
        );
        self.emit_peer_snapshot(true);
    }

    fn mark_all_peers_disconnected(&mut self, timestamp_ms: u64) {
        let mut changed = false;
        for state in self.peers.values_mut() {
            if state.connected {
                state.connected = false;
                state.disconnected_at_ms = Some(timestamp_ms);
                changed = true;
            }
        }
        if changed {
            self.emit_peer_snapshot(true);
        }
    }

    fn process_parser_idle(&mut self, timestamp_ms: u64) {
        let output = self.parser.on_idle(timestamp_ms);
        self.emit_protocol_output(output);

        let peer_ids = self.peer_parsers.keys().cloned().collect::<Vec<String>>();
        for peer_id in peer_ids {
            let Some(peer) = self.peers.get(&peer_id).map(|state| state.info.clone()) else {
                continue;
            };
            let Some(parser) = self.peer_parsers.get_mut(&peer_id) else {
                continue;
            };
            let output = parser.on_idle(timestamp_ms);
            self.emit_protocol_output_for_peer(output, Some(&peer));
        }
    }

    fn process_rx_for_peer(
        &mut self,
        data: &[u8],
        timestamp_ms: u64,
        peer: Option<&TransportPeer>,
    ) {
        match peer {
            Some(peer) => {
                let is_new_peer = self.note_peer_rx(peer, data.len(), timestamp_ms);
                if is_new_peer {
                    self.emit_log_for_peer(
                        LogLevel::Info,
                        format!("Peer observed: {} ({})", peer.id, peer.addr),
                        Some(peer),
                    );
                    self.emit_peer_snapshot(true);
                }

                if !self.peer_parsers.contains_key(&peer.id) {
                    match self.create_peer_parser(&peer.id) {
                        Ok(parser) => {
                            self.peer_parsers.insert(peer.id.clone(), parser);
                        }
                        Err(error) => {
                            self.emit_log_for_peer(
                                LogLevel::Error,
                                format!("Parser creation failed for {}: {}", peer.id, error),
                                Some(peer),
                            );
                            return;
                        }
                    }
                }

                let Some(parser) = self.peer_parsers.get_mut(&peer.id) else {
                    return;
                };
                let output = parser.on_rx(data, timestamp_ms);
                self.emit_protocol_output_for_peer(output, Some(peer));
                if !is_new_peer {
                    self.emit_peer_snapshot(false);
                }
            }
            None => {
                let output = self.parser.on_rx(data, timestamp_ms);
                self.emit_protocol_output(output);
            }
        }
    }

    fn note_peer_rx(&mut self, peer: &TransportPeer, byte_count: usize, timestamp_ms: u64) -> bool {
        let is_new_peer = !self.peers.contains_key(&peer.id);
        let state = self
            .peers
            .entry(peer.id.clone())
            .or_insert_with(|| WorkerPeerState::connected(peer.clone(), timestamp_ms));
        state.connected = true;
        state.rx_bytes = state.rx_bytes.saturating_add(byte_count as u64);
        state.last_rx_ms = Some(timestamp_ms);
        is_new_peer
    }

    fn note_peer_tx(&mut self, peer: &TransportPeer, byte_count: usize, timestamp_ms: u64) {
        let state = self
            .peers
            .entry(peer.id.clone())
            .or_insert_with(|| WorkerPeerState::connected(peer.clone(), timestamp_ms));
        state.connected = true;
        state.tx_bytes = state.tx_bytes.saturating_add(byte_count as u64);
        state.last_tx_ms = Some(timestamp_ms);
    }

    fn handle_tx_bytes(&mut self, data: &[u8]) -> Result<(), String> {
        let ts = now_millis();
        let has_peers = !self.transport.peers().is_empty();
        let target = if has_peers {
            TransportWriteTarget::Broadcast
        } else {
            TransportWriteTarget::Default
        };
        self.transport
            .write_all_to(&target, data)
            .map_err(|e| format!("Transport write failed: {}", e))?;
        self.transport
            .flush_to(&target)
            .map_err(|e| format!("Transport flush failed: {}", e))?;

        let peers = self.transport.peers();
        if peers.is_empty() {
            // Emit raw TX frame preview.
            self.emit_raw_frame(RawDirection::Tx, data, ts, None);

            // Also feed TX bytes to the parser (some parsers may track their own TX).
            let output = self.parser.on_rx(data, ts);
            self.emit_protocol_output(output);
        } else {
            for peer in peers {
                self.note_peer_tx(&peer, data.len(), ts);
                self.emit_raw_frame(RawDirection::Tx, data, ts, Some(&peer));
                if let Some(parser) = self.peer_parsers.get_mut(&peer.id) {
                    let output = parser.on_rx(data, ts);
                    self.emit_protocol_output_for_peer(output, Some(&peer));
                }
            }
            self.emit_peer_snapshot(false);
        }
        Ok(())
    }

    fn handle_tx_protocol_command(
        &mut self,
        request: ProtocolCommandRequest,
    ) -> Result<(), String> {
        let peers = self.transport.peers();
        if peers.is_empty() {
            if let Some(peer_id) = request.peer_id.as_deref() {
                return Err(format!("Peer {} is not connected", peer_id));
            }
            return self.handle_tx_protocol_command_for_default(request);
        }

        let selected_peers = if let Some(peer_id) = request.peer_id.as_deref() {
            let matching = peers
                .into_iter()
                .filter(|peer| peer.id == peer_id)
                .collect::<Vec<_>>();
            if matching.is_empty() {
                return Err(format!("Peer {} is not connected", peer_id));
            }
            matching
        } else {
            peers
        };

        for peer in selected_peers {
            if !self.peer_parsers.contains_key(&peer.id) {
                let parser = self.create_peer_parser(&peer.id)?;
                self.peer_parsers.insert(peer.id.clone(), parser);
            }

            let Some(parser) = self.peer_parsers.get_mut(&peer.id) else {
                continue;
            };
            let frames = parser.build_tx(request.clone().into())?;
            for frame in &frames {
                self.handle_tx_bytes_to_peer(&peer, frame)?;
            }
        }
        Ok(())
    }

    fn handle_tx_protocol_command_for_default(
        &mut self,
        request: ProtocolCommandRequest,
    ) -> Result<(), String> {
        match self.parser.build_tx(request.into()) {
            Ok(frames) => {
                for frame in &frames {
                    self.handle_tx_bytes(frame)?;
                }
                Ok(())
            }
            Err(e) => {
                self.emit_log(LogLevel::Error, format!("Protocol command failed: {}", e));
                Err(e)
            }
        }
    }

    fn handle_tx_bytes_to_peer(&mut self, peer: &TransportPeer, data: &[u8]) -> Result<(), String> {
        let ts = now_millis();
        let target = TransportWriteTarget::Peer(peer.id.clone());
        self.transport
            .write_all_to(&target, data)
            .map_err(|e| format!("Transport write failed for {}: {}", peer.id, e))?;
        self.transport
            .flush_to(&target)
            .map_err(|e| format!("Transport flush failed for {}: {}", peer.id, e))?;

        self.note_peer_tx(peer, data.len(), ts);
        self.emit_raw_frame(RawDirection::Tx, data, ts, Some(peer));
        self.emit_peer_snapshot(false);
        Ok(())
    }

    fn start_repeat_send(
        &mut self,
        data: Vec<u8>,
        total: Option<u64>,
        interval: Duration,
        run_id: u64,
    ) {
        let now = Instant::now();
        self.repeat_send = Some(RepeatSendState {
            run_id,
            data,
            total,
            interval,
            sent: 0,
            next_due: now,
            last_progress_emit: now,
        });
        self.emit_repeat_send(RepeatSendStatus::Started, run_id, 0, total, None);
    }

    fn stop_repeat_send(&mut self, run_id: u64) {
        let Some(state) = self.repeat_send.take() else {
            return;
        };

        if state.run_id == run_id {
            self.emit_repeat_send(
                RepeatSendStatus::Stopped,
                state.run_id,
                state.sent,
                state.total,
                None,
            );
        } else {
            self.repeat_send = Some(state);
        }
    }

    fn process_repeat_send_due(&mut self, now: Instant) {
        for _ in 0..MAX_REPEAT_SEND_CATCH_UP_PER_LOOP {
            let Some(mut state) = self.repeat_send.take() else {
                return;
            };

            if now < state.next_due {
                self.repeat_send = Some(state);
                return;
            }

            if let Err(error) = self.handle_tx_bytes(&state.data) {
                self.emit_log(LogLevel::Error, format!("TX repeat write error: {}", error));
                self.emit_repeat_send(
                    RepeatSendStatus::Error,
                    state.run_id,
                    state.sent,
                    state.total,
                    Some(error),
                );
                return;
            }

            state.sent += 1;
            state.next_due += state.interval;

            if state.total.is_some_and(|total| state.sent >= total) {
                self.emit_repeat_send(
                    RepeatSendStatus::Complete,
                    state.run_id,
                    state.sent,
                    state.total,
                    None,
                );
                return;
            }

            if state.sent == 1
                || now.duration_since(state.last_progress_emit) >= REPEAT_SEND_PROGRESS_INTERVAL
            {
                state.last_progress_emit = now;
                self.emit_repeat_send(
                    RepeatSendStatus::Progress,
                    state.run_id,
                    state.sent,
                    state.total,
                    None,
                );
            }

            self.repeat_send = Some(state);
        }
    }

    fn sleep_until_next_activity(&self) {
        let sleep_for = self
            .repeat_send
            .as_ref()
            .map(|state| state.next_due.saturating_duration_since(Instant::now()))
            .unwrap_or(WORKER_IDLE_SLEEP)
            .min(WORKER_IDLE_SLEEP);

        if sleep_for.is_zero() {
            std::thread::yield_now();
        } else {
            std::thread::sleep(sleep_for);
        }
    }

    // -- Event emission helpers --------------------------------------------

    fn emit_status(&self, status: SessionStatus, message: Option<String>) {
        let _ = self.app_handle.emit(
            "session-status",
            SessionStatusEvent {
                session_id: self.session_id.clone(),
                status,
                message,
            },
        );
    }

    fn emit_log(&self, level: LogLevel, message: String) {
        self.emit_log_for_peer(level, message, None);
    }

    fn emit_log_for_peer(&self, level: LogLevel, message: String, peer: Option<&TransportPeer>) {
        let _ = self.app_handle.emit(
            "session-logs",
            vec![SessionLogEntry {
                session_id: self.session_id.clone(),
                peer_id: peer.map(|p| p.id.clone()),
                peer_addr: peer.map(|p| p.addr.clone()),
                timestamp_ms: now_millis(),
                level,
                message,
            }],
        );
    }

    fn emit_repeat_send(
        &self,
        status: RepeatSendStatus,
        run_id: u64,
        sent_count: u64,
        total_count: Option<u64>,
        message: Option<String>,
    ) {
        let _ = self.app_handle.emit(
            "session-repeat-send",
            SessionRepeatSendEvent {
                session_id: self.session_id.clone(),
                run_id,
                status,
                sent_count,
                total_count,
                message,
            },
        );
    }

    fn emit_peer_snapshot(&mut self, force: bool) {
        if !force && self.last_peer_snapshot_emit.elapsed() < PEER_SNAPSHOT_MIN_INTERVAL {
            return;
        }

        self.last_peer_snapshot_emit = Instant::now();
        let mut peers = self
            .peers
            .values()
            .map(WorkerPeerState::to_event)
            .collect::<Vec<_>>();
        peers.sort_by(|a, b| a.peer_id.cmp(&b.peer_id));

        let _ = self.app_handle.emit(
            "session-peers",
            SessionPeerSnapshotEvent {
                session_id: self.session_id.clone(),
                peers,
            },
        );
    }

    fn emit_raw_frame(
        &mut self,
        direction: RawDirection,
        data: &[u8],
        ts: u64,
        peer: Option<&TransportPeer>,
    ) {
        self.frame_id_counter += 1;

        let (text_preview, hex_preview) = format_raw_frame_data(data);

        self.pending_raw_frames.push(RawFrameEvent {
            session_id: self.session_id.clone(),
            peer_id: peer.map(|p| p.id.clone()),
            peer_addr: peer.map(|p| p.addr.clone()),
            frame_id: self.frame_id_counter.to_string(),
            timestamp_ms: ts,
            direction,
            size_bytes: data.len(),
            text_preview: Some(text_preview),
            hex_preview,
            truncated: false,
        });

        if self.pending_raw_frames.len() >= RAW_FRAME_BATCH_LIMIT
            || self.last_raw_frame_emit.elapsed() >= RAW_FRAME_EMIT_INTERVAL
        {
            self.flush_raw_frames();
        }
    }

    fn flush_raw_frames(&mut self) {
        if self.pending_raw_frames.is_empty() {
            return;
        }

        let frames = std::mem::take(&mut self.pending_raw_frames);
        self.last_raw_frame_emit = Instant::now();
        let _ = self.app_handle.emit("session-raw-frames", frames);
    }

    fn emit_protocol_output(&mut self, output: ProtocolOutput) {
        self.emit_protocol_output_for_peer(output, None);
    }

    fn emit_protocol_output_for_peer(
        &mut self,
        output: ProtocolOutput,
        peer: Option<&TransportPeer>,
    ) {
        // Fix up session_id on all items.
        let sid = &self.session_id;

        if !output.decoded_messages.is_empty() {
            let _ = self.app_handle.emit(
                "session-decoded-messages",
                output
                    .decoded_messages
                    .iter()
                    .map(|m| DecodedMessage {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        message_key: scoped_peer_key(peer, &m.message_key),
                        ..m.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.new_channels.is_empty() {
            let _ = self.app_handle.emit(
                "session-channel-descriptors",
                output
                    .new_channels
                    .iter()
                    .map(|c| ChannelDescriptor {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        channel_key: scoped_peer_key(peer, &c.channel_key),
                        display_name: scoped_peer_display(peer, &c.display_name),
                        ..c.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.channel_samples.is_empty() {
            let samples = output
                .channel_samples
                .iter()
                .map(|s| ChannelSample {
                    session_id: sid.clone(),
                    peer_id: peer.map(|p| p.id.clone()),
                    peer_addr: peer.map(|p| p.addr.clone()),
                    channel_key: scoped_peer_key(peer, &s.channel_key),
                    ..s.clone()
                })
                .collect::<Vec<_>>();
            emit_channel_samples_in_batches(&self.app_handle, samples);
        }

        if !output.logs.is_empty() {
            let _ = self.app_handle.emit(
                "session-logs",
                output
                    .logs
                    .iter()
                    .map(|log_entry| SessionLogEntry {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        ..log_entry.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.mavlink_params.is_empty() {
            let _ = self.app_handle.emit(
                "session-mavlink-params",
                output
                    .mavlink_params
                    .iter()
                    .map(|param| MavlinkParameterValueEvent {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        ..param.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.mavlink_autopilot_versions.is_empty() {
            let _ = self.app_handle.emit(
                "session-mavlink-autopilot-versions",
                output
                    .mavlink_autopilot_versions
                    .iter()
                    .map(|version| MavlinkAutopilotVersionEvent {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        ..version.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if output.remote_log_catalog_changed {
            let _ = self.app_handle.emit(
                "session-remote-log-catalog",
                output
                    .remote_log_catalog
                    .iter()
                    .map(|e| RemoteLogEntry {
                        session_id: sid.clone(),
                        peer_id: peer.map(|p| p.id.clone()),
                        peer_addr: peer.map(|p| p.addr.clone()),
                        ..e.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.remote_log_progress.is_empty() {
            let _ = self.app_handle.emit(
                "session-remote-log-download-progress",
                output
                    .remote_log_progress
                    .iter()
                    .map(|p| RemoteLogDownloadProgress {
                        session_id: sid.clone(),
                        peer_id: peer.map(|peer| peer.id.clone()),
                        peer_addr: peer.map(|peer| peer.addr.clone()),
                        ..p.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.remote_log_delete_progress.is_empty() {
            let _ = self.app_handle.emit(
                "session-remote-log-delete-progress",
                output
                    .remote_log_delete_progress
                    .iter()
                    .map(|p| RemoteLogDeleteProgress {
                        session_id: sid.clone(),
                        peer_id: peer.map(|peer| peer.id.clone()),
                        peer_addr: peer.map(|peer| peer.addr.clone()),
                        ..p.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        // Send any pending TX frames (retry requests, LOG_REQUEST_END, etc.).
        let mut emitted_pending_tx = false;
        for frame in &output.pending_tx {
            let target = peer
                .map(|p| TransportWriteTarget::Peer(p.id.clone()))
                .unwrap_or(TransportWriteTarget::Default);
            let _ = self.transport.write_all_to(&target, frame);
            let _ = self.transport.flush_to(&target);
            if let Some(peer) = peer {
                self.note_peer_tx(peer, frame.len(), now_millis());
                emitted_pending_tx = true;
            }
        }
        if emitted_pending_tx {
            self.emit_peer_snapshot(false);
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Emit protocol output for a given session_id (standalone version for
/// contexts that don't have a SessionWorker reference, e.g. file session).
fn emit_output_for(session_id: &str, app_handle: &AppHandle, output: ProtocolOutput) {
    let sid = session_id;

    if !output.decoded_messages.is_empty() {
        let _ = app_handle.emit(
            "session-decoded-messages",
            output
                .decoded_messages
                .iter()
                .map(|m| DecodedMessage {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..m.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.new_channels.is_empty() {
        let _ = app_handle.emit(
            "session-channel-descriptors",
            output
                .new_channels
                .iter()
                .map(|c| ChannelDescriptor {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..c.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.channel_samples.is_empty() {
        let samples = output
            .channel_samples
            .iter()
            .map(|s| ChannelSample {
                session_id: sid.to_string(),
                peer_id: None,
                peer_addr: None,
                ..s.clone()
            })
            .collect::<Vec<_>>();
        emit_channel_samples_in_batches(app_handle, samples);
    }

    if !output.logs.is_empty() {
        let _ = app_handle.emit(
            "session-logs",
            output
                .logs
                .iter()
                .map(|log_entry| SessionLogEntry {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..log_entry.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.mavlink_params.is_empty() {
        let _ = app_handle.emit(
            "session-mavlink-params",
            output
                .mavlink_params
                .iter()
                .map(|param| MavlinkParameterValueEvent {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..param.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.mavlink_autopilot_versions.is_empty() {
        let _ = app_handle.emit(
            "session-mavlink-autopilot-versions",
            output
                .mavlink_autopilot_versions
                .iter()
                .map(|version| MavlinkAutopilotVersionEvent {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..version.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if output.remote_log_catalog_changed {
        let _ = app_handle.emit(
            "session-remote-log-catalog",
            output
                .remote_log_catalog
                .iter()
                .map(|e| RemoteLogEntry {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..e.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.remote_log_progress.is_empty() {
        let _ = app_handle.emit(
            "session-remote-log-download-progress",
            output
                .remote_log_progress
                .iter()
                .map(|p| RemoteLogDownloadProgress {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..p.clone()
                })
                .collect::<Vec<_>>(),
        );
    }

    if !output.remote_log_delete_progress.is_empty() {
        let _ = app_handle.emit(
            "session-remote-log-delete-progress",
            output
                .remote_log_delete_progress
                .iter()
                .map(|p| RemoteLogDeleteProgress {
                    session_id: sid.to_string(),
                    peer_id: None,
                    peer_addr: None,
                    ..p.clone()
                })
                .collect::<Vec<_>>(),
        );
    }
}

fn format_raw_frame_data(data: &[u8]) -> (String, String) {
    let text = String::from_utf8_lossy(data).to_string();
    let hex = data
        .iter()
        .map(|byte| format!("{:02x}", byte))
        .collect::<Vec<_>>()
        .join(" ");
    (text, hex)
}

fn emit_channel_samples_in_batches(app_handle: &AppHandle, samples: Vec<ChannelSample>) {
    for chunk in samples.chunks(CHANNEL_SAMPLE_EMIT_BATCH_LIMIT) {
        let _ = app_handle.emit("session-channel-samples", chunk.to_vec());
    }
}

fn scoped_peer_key(peer: Option<&TransportPeer>, key: &str) -> String {
    match peer {
        Some(peer) => format!("peer:{}:{}", peer.id, key),
        None => key.to_string(),
    }
}

fn scoped_peer_display(peer: Option<&TransportPeer>, display_name: &str) -> String {
    match peer {
        Some(peer) => format!("{} {}", peer.id, display_name),
        None => display_name.to_string(),
    }
}

fn emit_session_status(
    app_handle: &AppHandle,
    session_id: &str,
    status: SessionStatus,
    message: Option<String>,
) {
    let _ = app_handle.emit(
        "session-status",
        SessionStatusEvent {
            session_id: session_id.to_string(),
            status,
            message,
        },
    );
}

fn consume_startup_commands(cmd_rx: &mpsc::Receiver<WorkerCommand>) -> bool {
    let mut cancelled = false;
    while let Ok(command) = cmd_rx.try_recv() {
        match command {
            WorkerCommand::Disconnect => cancelled = true,
            WorkerCommand::SendProtocolCommand { reply_tx, .. } => {
                let _ = reply_tx.send(Err("Session is still connecting".into()));
            }
            WorkerCommand::QueryPlotData { reply_tx, .. } => {
                let _ = reply_tx.send(Err("Session is still loading".into()));
            }
            WorkerCommand::SendBytes(_)
            | WorkerCommand::StartRepeatSend { .. }
            | WorkerCommand::StopRepeatSend { .. } => {}
        }
    }
    cancelled
}

fn ensure_worker_ready(handle: &ActiveWorkerHandle, session_id: &str) -> Result<(), String> {
    if handle.disconnect_requested {
        return Err(format!("Session {} is disconnecting", session_id));
    }
    if !handle.ready {
        return Err(format!("Session {} is still connecting", session_id));
    }
    Ok(())
}

fn mark_worker_ready(
    active_tx: &Arc<Mutex<HashMap<String, ActiveWorkerHandle>>>,
    session_id: &str,
    worker_id: u64,
) -> bool {
    let mut active = active_tx.lock().unwrap();
    if let Some(handle) = active.get_mut(session_id) {
        if handle.worker_id == worker_id && !handle.disconnect_requested {
            handle.ready = true;
            return true;
        }
    }
    false
}

fn notify_stop_waiters(mut handle: ActiveWorkerHandle) {
    for waiter in handle.stop_waiters.drain(..) {
        let _ = waiter.send(());
    }
}

fn cleanup_worker_slot(
    active_tx: &Arc<Mutex<HashMap<String, ActiveWorkerHandle>>>,
    session_id: &str,
    worker_id: u64,
) {
    let mut active = active_tx.lock().unwrap();
    let should_remove = active
        .get(session_id)
        .map(|handle| handle.worker_id == worker_id)
        .unwrap_or(false);
    let removed = should_remove.then(|| active.remove(session_id)).flatten();
    drop(active);
    if let Some(handle) = removed {
        notify_stop_waiters(handle);
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Config validation
// ---------------------------------------------------------------------------

/// Determine the application document root for downloaded logs.
pub(crate) fn make_download_dir(app_handle: &AppHandle) -> std::path::PathBuf {
    app_handle
        .path()
        .document_dir()
        .map(|documents| documents.join(DOCUMENTS_APP_DIR_NAME))
        .unwrap_or_else(|e| {
            log::warn!(
                "Failed to resolve documents directory for remote logs: {}",
                e
            );
            app_handle
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."))
        })
}

fn validate_session_config(config: &SessionConfig) -> Result<(), String> {
    let is_file = matches!(config.transport, TransportConfig::File { .. });
    let is_file_log_parser = matches!(config.parser, ParserConfig::Hlog { .. })
        || matches!(
            config.parser,
            ParserConfig::Custom { ref id, .. } if id == "ulg"
        );

    if is_file && !is_file_log_parser {
        return Err("File transport requires HLOG or ULG parser".into());
    }
    if is_file_log_parser && !is_file {
        return Err("HLOG/ULG parser requires file transport".into());
    }
    if let TransportConfig::File { read_only, .. } = &config.transport {
        if !read_only {
            return Err("File transport must be read-only".into());
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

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
            limits: None,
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
            limits: None,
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
            limits: None,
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
            limits: None,
        };
        assert!(mgr.create_session(config).is_err());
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
            limits: None,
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
            limits: None,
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
            limits: None,
        };
        assert!(mgr.create_session(config).is_ok());

        let err = mgr
            .send_session_bytes("good-file", vec![0x01, 0x02])
            .unwrap_err();
        assert!(err.contains("read-only"));
    }

    #[test]
    fn cleanup_worker_slot_removes_matching_worker() {
        let active_tx = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel();
        active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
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
        let (tx, _rx) = mpsc::channel();
        active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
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
        let (tx, _rx) = mpsc::channel();
        let (waiter_tx, waiter_rx) = oneshot::channel();
        active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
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
        let (tx, rx) = mpsc::channel();
        mgr.active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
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
            limits: None,
        };
        mgr.create_session(config).unwrap();
        let (tx, _rx) = mpsc::channel();
        mgr.active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
                worker_id: 7,
                tx,
                ready: false,
                disconnect_requested: false,
                stop_waiters: Vec::new(),
            },
        );

        let error = mgr
            .send_session_bytes("session-1", vec![1])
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
            limits: None,
        };
        mgr.create_session(config.clone()).unwrap();
        let (tx, _rx) = mpsc::channel();
        mgr.active_tx.lock().unwrap().insert(
            "session-1".into(),
            ActiveWorkerHandle {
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
}
