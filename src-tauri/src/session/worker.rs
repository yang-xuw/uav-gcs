//! Owns a transport and its parsers for one connection lifetime.
use super::events::SessionEmitter;
use crate::protocol::{registry, ProtocolAdapter, ProtocolOutput};
use crate::session::events::{
    emit_protocol_output as publish_protocol_output, emit_session_status, now_millis,
};
use crate::session::types::{
    LogLevel, ProtocolCommandRequest, RawDirection, RawFrameEvent, RepeatSendStatus,
    SessionLogEntry, SessionMessageQueryRequest, SessionMessageQueryResponse, SessionPeerInfo,
    SessionPeerSnapshotEvent, SessionRepeatSendEvent, SessionStatus, SessionStatusEvent,
};
use crate::transport::{TransportPeer, TransportReadEvent, TransportWriteTarget};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

mod file;
mod peers;
mod repeat_send;
mod transmit;

const REPEAT_SEND_PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
const WORKER_IDLE_SLEEP: Duration = Duration::from_millis(5);
const MAX_REPEAT_SEND_CATCH_UP_PER_LOOP: usize = 32;
const PEER_SNAPSHOT_MIN_INTERVAL: Duration = Duration::from_millis(250);
const RAW_FRAME_EMIT_INTERVAL: Duration = Duration::from_millis(50);
const RAW_FRAME_BATCH_LIMIT: usize = 512;

pub(super) enum WorkerCommand {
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
        reply_tx: oneshot::Sender<Result<(), String>>,
    },
    QueryMessage {
        request: SessionMessageQueryRequest,
        reply_tx: oneshot::Sender<Result<SessionMessageQueryResponse, String>>,
    },
    Disconnect,
}

// ---------------------------------------------------------------------------
// Session worker
// ---------------------------------------------------------------------------

pub(super) struct SessionWorker {
    session_id: String,
    events: SessionEmitter,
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
    console_target: Option<transmit::ConsoleTarget>,
    total: Option<u64>,
    interval: Duration,
    sent: u64,
    next_due: Instant,
    last_progress_emit: Instant,
}

impl SessionWorker {
    pub(super) fn run(
        session_id: String,
        events: SessionEmitter,
        transport: Box<dyn crate::transport::Transport>,
        parser: Box<dyn ProtocolAdapter>,
        parser_id: String,
        download_root: Option<PathBuf>,
        cmd_rx: mpsc::Receiver<WorkerCommand>,
    ) {
        let mut worker = SessionWorker {
            session_id,
            events,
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

        while worker.running && !worker.events.flow.stopped() {
            // Process commands.
            for _ in 0..32 {
                if worker.events.flow.stopped() {
                    break;
                }
                let Ok(cmd) = worker.cmd_rx.try_recv() else {
                    break;
                };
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
                        if let Err(error) =
                            worker.start_repeat_send(data, total, interval, run_id, None)
                        {
                            worker.emit_repeat_send(
                                RepeatSendStatus::Error,
                                run_id,
                                0,
                                total,
                                Some(error),
                            );
                        }
                    }
                    WorkerCommand::StopRepeatSend { run_id } => {
                        worker.stop_repeat_send(run_id);
                    }
                    WorkerCommand::SendProtocolCommand { request, reply_tx } => {
                        let result = worker.handle_tx_protocol_command(request);
                        let _ = reply_tx.send(result);
                    }
                    WorkerCommand::QueryMessage { reply_tx, .. } => {
                        let _ = reply_tx.send(Err("Message history requires a log file".into()));
                    }
                    WorkerCommand::Disconnect => {
                        worker.running = false;
                        break;
                    }
                }
            }

            if !worker.running || worker.events.flow.stopped() {
                break;
            }
            worker.process_repeat_send_due(Instant::now());

            // Give parsers a regular idle tick for timeout-driven work.
            worker.process_parser_idle(now_millis());

            let retained_bytes = worker.parser.retained_memory_bytes()
                + worker
                    .peer_parsers
                    .values()
                    .map(|parser| parser.retained_memory_bytes())
                    .sum::<usize>();
            if worker
                .events
                .flow
                .observe_parser_bytes(retained_bytes)
                .is_err()
            {
                break;
            }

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
        if let Some(error) = worker.events.flow.failure() {
            worker.failed = true;
            worker.emit_status(SessionStatus::Error, Some(error));
        }
        worker.parser.on_disconnect();
        for parser in worker.peer_parsers.values_mut() {
            parser.on_disconnect();
        }
        worker.mark_all_peers_disconnected(now_millis());
        if !worker.failed {
            worker.emit_status(SessionStatus::Disconnecting, None);
            let _ = worker.events.emit(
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

    // -- Event emission helpers --------------------------------------------

    fn emit_status(&self, status: SessionStatus, message: Option<String>) {
        let _ = self.events.emit(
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
        let _ = self.events.emit(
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
        let _ = self.events.emit(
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

        let _ = self.events.emit(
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

        if self
            .pending_raw_frames
            .iter()
            .map(|frame| frame.size_bytes)
            .sum::<usize>()
            + data.len()
            > 128 * 1024
        {
            self.flush_raw_frames();
        }
        self.pending_raw_frames.push(RawFrameEvent {
            session_id: self.session_id.clone(),
            peer_id: peer.map(|p| p.id.clone()),
            peer_addr: peer.map(|p| p.addr.clone()),
            frame_id: self.events.frame_id(self.frame_id_counter),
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
        let _ = self.events.emit("session-raw-frames", frames);
    }

    fn emit_protocol_output(&mut self, output: ProtocolOutput) {
        self.emit_protocol_output_for_peer(output, None);
    }

    fn emit_protocol_output_for_peer(
        &mut self,
        output: ProtocolOutput,
        peer: Option<&TransportPeer>,
    ) {
        let pending_tx = publish_protocol_output(&self.events, &self.session_id, peer, output);
        for frame in pending_tx {
            let result = match peer {
                Some(peer) => self.handle_tx_bytes_to_peer(peer, &frame),
                None => self.handle_tx_bytes(&frame),
            };
            if let Err(error) = result {
                self.emit_log_for_peer(
                    LogLevel::Error,
                    format!("Protocol TX failed: {error}"),
                    peer,
                );
            }
        }
    }
}

pub(super) fn format_raw_frame_data(data: &[u8]) -> (String, String) {
    let text = String::from_utf8_lossy(data).to_string();
    let hex = data
        .iter()
        .map(|byte| format!("{:02x}", byte))
        .collect::<Vec<_>>()
        .join(" ");
    (text, hex)
}
