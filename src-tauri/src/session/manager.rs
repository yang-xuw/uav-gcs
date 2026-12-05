use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use super::delivery::{ConnectionFlow, EventDelivery};
use super::events::{emit_session_status, SessionEmitter, SessionEventStream};
use super::worker::{SessionWorker, WorkerCommand};
use crate::protocol::registry;
use crate::session::types::{
    ParserDescriptor, ProtocolCommandRequest, SessionConfig, SessionMessageQueryRequest,
    SessionMessageQueryResponse, SessionStatus, SessionStatusEvent, TransportConfig,
};

pub(super) const REPEAT_SEND_MAX_COUNT: u64 = 100_000;
pub(super) const REPEAT_SEND_MAX_INTERVAL_MS: u64 = 100_000;
const DOCUMENTS_APP_DIR_NAME: &str = "uav-gcs";

// ---------------------------------------------------------------------------
// Session manager
// ---------------------------------------------------------------------------

pub struct SessionManager {
    sessions: Mutex<HashMap<String, SessionDef>>,
    /// Per-session command senders for active workers.
    active_tx: Arc<Mutex<HashMap<String, ActiveWorkerHandle>>>,
    next_worker_id: AtomicU64,
    pub(crate) delivery: Arc<EventDelivery>,
    event_stream: Arc<SessionEventStream>,
}

struct SessionDef {
    config: SessionConfig,
}

struct ActiveWorkerHandle {
    worker_id: u64,
    tx: mpsc::SyncSender<WorkerCommand>,
    flow: ConnectionFlow,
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
            delivery: Arc::new(EventDelivery::default()),
            event_stream: Arc::new(SessionEventStream::default()),
        }
    }

    /// Routes every worker's events to the frontend's current channel.
    pub fn subscribe_events(&self, channel: Channel<InvokeResponseBody>) {
        self.event_stream.subscribe(channel);
        self.delivery.forget_in_flight();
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
        let mut sessions = self.sessions.lock().unwrap();
        if self.active_tx.lock().unwrap().contains_key(&id) {
            return Err(format!(
                "Session {} must be disconnected before it can be updated",
                id
            ));
        }
        if !sessions.contains_key(&id) {
            return Err(format!("Session {} not found", id));
        }
        sessions.insert(id, SessionDef { config });
        Ok(())
    }

    pub fn remove_session(&self, session_id: &str) -> Result<(), String> {
        let mut sessions = self.sessions.lock().unwrap();
        if self.active_tx.lock().unwrap().contains_key(session_id) {
            return Err(format!(
                "Session {} must finish disconnecting before it can be removed",
                session_id
            ));
        }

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
        document_path: Option<String>,
    ) -> Result<oneshot::Receiver<Result<(), String>>, String> {
        let sessions = self.sessions.lock().unwrap();
        let mut config = sessions
            .get(session_id)
            .map(|def| def.config.clone())
            .ok_or_else(|| format!("Session {} not found", session_id))?;
        if let Some(document_path) = document_path {
            let TransportConfig::File { path, .. } = &mut config.transport else {
                return Err("Select a source log session".into());
            };
            *path = document_path;
        }
        let mut active = self.active_tx.lock().unwrap();
        if let Some(handle) = active.get(session_id) {
            return Err(if handle.disconnect_requested {
                format!("Session {} is still disconnecting", session_id)
            } else if handle.ready {
                format!("Session {} is already connected", session_id)
            } else {
                format!("Session {} is already connecting", session_id)
            });
        }

        let is_file = matches!(config.transport, TransportConfig::File { .. });
        let sid = session_id.to_string();
        let worker_id = self.next_worker_id.fetch_add(1, Ordering::Relaxed);

        if active.len() >= 16 {
            return Err("At most 16 sessions can be connected simultaneously".into());
        }
        let flow = self.delivery.open(worker_id);
        let events = SessionEmitter::new(
            self.event_stream.clone(),
            sid.clone(),
            worker_id,
            flow.clone(),
        );
        let _ = events.emit(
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

        let (tx, rx) = mpsc::sync_channel::<WorkerCommand>(64);
        let (startup_tx, startup_rx) = oneshot::channel::<Result<(), String>>();
        {
            active.insert(
                sid.clone(),
                ActiveWorkerHandle {
                    worker_id,
                    tx,
                    flow,
                    ready: false,
                    disconnect_requested: false,
                    stop_waiters: Vec::new(),
                },
            );
        }

        drop(active);
        drop(sessions);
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
                        &events,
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

            let parser_id = config_for_worker.parser.id().to_string();

            let mut parser = match registry::create_parser(&parser_id) {
                Ok(parser) => parser,
                Err(error) => {
                    emit_session_status(
                        &events,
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
                emit_session_status(&events, &sid_clone, SessionStatus::Idle, None);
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
                        &events,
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
                emit_session_status(&events, &sid_clone, SessionStatus::Idle, None);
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
                emit_session_status(&events, &sid_clone, SessionStatus::Idle, None);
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
                SessionWorker::run_file_session(sid_clone.clone(), events, transport, parser, rx);
            } else {
                emit_session_status(&events, &sid_clone, SessionStatus::Connected, None);
                if let Some(sender) = startup_tx.take() {
                    let _ = sender.send(Ok(()));
                }
                SessionWorker::run(
                    sid_clone.clone(),
                    events,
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
        handle.flow.stop();
        if matches!(
            handle.tx.try_send(WorkerCommand::Disconnect),
            Err(mpsc::TrySendError::Disconnected(_))
        ) {
            if let Some(handle) = active.remove(session_id) {
                notify_stop_waiters(handle);
            }
        }
        Ok(waiter_rx)
    }

    // -- Send ---------------------------------------------------------------

    pub fn send_session_bytes(
        &self,
        session_id: &str,
        bytes: Vec<u8>,
        generation: Option<u64>,
    ) -> Result<(), String> {
        validate_command_size(bytes.len())?;
        self.ensure_tx_allowed(session_id, false)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, session_id)?;
        ensure_worker_generation(handle, generation, "Transmission")?;
        handle
            .tx
            .try_send(WorkerCommand::SendBytes(bytes))
            .map_err(command_queue_error)
    }

    pub fn start_session_repeat_send(
        &self,
        session_id: &str,
        bytes: Vec<u8>,
        count: u64,
        interval_ms: u64,
        run_id: u64,
        generation: Option<u64>,
    ) -> Result<(), String> {
        self.ensure_tx_allowed(session_id, false)?;
        validate_command_size(bytes.len())?;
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
        ensure_worker_generation(handle, generation, "Repeat transmission")?;
        handle
            .tx
            .try_send(WorkerCommand::StartRepeatSend {
                data: bytes,
                total,
                interval: Duration::from_millis(interval_ms),
                run_id,
            })
            .map_err(command_queue_error)
    }

    pub fn stop_session_repeat_send(&self, session_id: &str, run_id: u64) -> Result<(), String> {
        self.ensure_tx_allowed(session_id, false)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, session_id)?;
        handle
            .tx
            .try_send(WorkerCommand::StopRepeatSend { run_id })
            .map_err(command_queue_error)
    }

    pub fn start_session_protocol_command(
        &self,
        request: ProtocolCommandRequest,
    ) -> Result<oneshot::Receiver<Result<(), String>>, String> {
        validate_command_size(
            serde_json::to_vec(&request)
                .map_err(|error| error.to_string())?
                .len(),
        )?;
        let session_id = request.session_id.clone();
        let require_single_stream = request.peer_id.is_none()
            && matches!(
                request.command_id.as_str(),
                "terminal.write" | "console.write" | "console.repeat.start"
            );
        self.ensure_tx_allowed(&session_id, require_single_stream)?;
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(&session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        ensure_worker_ready(handle, &session_id)?;
        ensure_worker_generation(handle, request.generation, "Protocol command")?;
        let (reply_tx, reply_rx) = oneshot::channel();
        handle
            .tx
            .try_send(WorkerCommand::SendProtocolCommand { request, reply_tx })
            .map_err(command_queue_error)?;

        Ok(reply_rx)
    }

    pub fn start_session_message_query(
        &self,
        request: SessionMessageQueryRequest,
    ) -> Result<oneshot::Receiver<Result<SessionMessageQueryResponse, String>>, String> {
        validate_command_size(request.message_key.len())?;
        {
            let sessions = self.sessions.lock().unwrap();
            let session = sessions
                .get(&request.session_id)
                .ok_or("Session does not exist")?;
            if !matches!(session.config.transport, TransportConfig::File { .. }) {
                return Err("Message history requires a log file".into());
            }
        }
        let active = self.active_tx.lock().unwrap();
        let handle = active
            .get(&request.session_id)
            .ok_or("Source log is no longer open")?;
        ensure_worker_ready(handle, &request.session_id)?;
        ensure_worker_generation(handle, Some(request.generation), "Message query")?;
        let (reply_tx, reply_rx) = oneshot::channel();
        handle
            .tx
            .try_send(WorkerCommand::QueryMessage { request, reply_tx })
            .map_err(command_queue_error)?;
        Ok(reply_rx)
    }

    fn ensure_tx_allowed(
        &self,
        session_id: &str,
        require_single_stream: bool,
    ) -> Result<(), String> {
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
        if require_single_stream
            && matches!(
                config.transport,
                TransportConfig::TcpServer { .. } | TransportConfig::Udp { .. }
            )
        {
            return Err("Select an explicit connected peer".into());
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Worker commands
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn validate_command_size(bytes: usize) -> Result<(), String> {
    if bytes > 256 * 1024 {
        Err("Command payload exceeds 256 KiB".into())
    } else {
        Ok(())
    }
}

fn command_queue_error(error: mpsc::TrySendError<WorkerCommand>) -> String {
    match error {
        mpsc::TrySendError::Full(_) => {
            "Session command queue is full; retry after pending commands finish".into()
        }
        mpsc::TrySendError::Disconnected(_) => "Session worker is gone".into(),
    }
}

fn consume_startup_commands(cmd_rx: &mpsc::Receiver<WorkerCommand>) -> bool {
    let mut cancelled = false;
    while let Ok(command) = cmd_rx.try_recv() {
        match command {
            WorkerCommand::Disconnect => cancelled = true,
            WorkerCommand::SendProtocolCommand { reply_tx, .. } => {
                let _ = reply_tx.send(Err("Session is still connecting".into()));
            }
            WorkerCommand::QueryMessage { reply_tx, .. } => {
                let _ = reply_tx.send(Err("Session is still loading".into()));
            }
            WorkerCommand::SendBytes(_)
            | WorkerCommand::StartRepeatSend { .. }
            | WorkerCommand::StopRepeatSend { .. } => {}
        }
    }
    cancelled
}

fn ensure_worker_generation(
    handle: &ActiveWorkerHandle,
    generation: Option<u64>,
    operation: &str,
) -> Result<(), String> {
    if generation.is_some_and(|generation| generation != handle.worker_id) {
        return Err(format!("{operation} belongs to a previous connection"));
    }
    Ok(())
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
    registry::validate_config(&config.parser, &config.transport)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
#[path = "../../../test/rust/session/manager.rs"]
mod tests;
