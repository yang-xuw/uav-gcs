use std::collections::HashMap;
use std::sync::{mpsc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Emitter};

use crate::protocol::registry;
use crate::protocol::{ProtocolAdapter, ProtocolOutput};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedMessage, LogLevel, ParserDescriptor,
    ProtocolCommandRequest, RawDirection, RawFrameEvent, SessionConfig, SessionLogEntry,
    SessionStatus, SessionStatusEvent,
};

// ---------------------------------------------------------------------------
// Session manager
// ---------------------------------------------------------------------------

pub struct SessionManager {
    sessions: Mutex<HashMap<String, SessionDef>>,
    /// Per-session command senders for active workers.
    active_tx: Mutex<HashMap<String, mpsc::Sender<WorkerCommand>>>,
}

struct SessionDef {
    config: SessionConfig,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            active_tx: Mutex::new(HashMap::new()),
        }
    }

    // -- Parser listing -----------------------------------------------------

    pub fn list_parsers(&self) -> Vec<ParserDescriptor> {
        registry::list_parsers()
    }

    // -- Session CRUD -------------------------------------------------------

    pub fn create_session(&self, config: SessionConfig) -> Result<(), String> {
        let id = config.id.clone();
        let mut sessions = self.sessions.lock().unwrap();
        if sessions.contains_key(&id) {
            return Err(format!("Session {} already exists", id));
        }
        sessions.insert(id, SessionDef { config });
        Ok(())
    }

    pub fn update_session(&self, config: SessionConfig) -> Result<(), String> {
        let id = config.id.clone();
        let mut sessions = self.sessions.lock().unwrap();
        if !sessions.contains_key(&id) {
            return Err(format!("Session {} not found", id));
        }
        sessions.insert(id, SessionDef { config });
        Ok(())
    }

    pub fn remove_session(&self, session_id: &str) -> Result<(), String> {
        // Disconnect first if active.
        self.disconnect_session(session_id)?;

        let mut sessions = self.sessions.lock().unwrap();
        sessions
            .remove(session_id)
            .map(|_| ())
            .ok_or_else(|| format!("Session {} not found", session_id))
    }

    // -- Connect / Disconnect -----------------------------------------------

    pub fn connect_session(
        &self,
        session_id: &str,
        app_handle: AppHandle,
    ) -> Result<(), String> {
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
            if active.contains_key(session_id) {
                return Err(format!("Session {} is already connected", session_id));
            }
        }

        // Open transport.
        let transport = crate::transport::open_transport(&config.transport)?;

        // Instantiate parser.
        let parser_id = match &config.parser {
            crate::session::types::ParserConfig::Raw { .. } => "raw",
            crate::session::types::ParserConfig::Mavlink { .. } => "mavlink",
            crate::session::types::ParserConfig::Hlog { .. } => "hlog",
            crate::session::types::ParserConfig::Custom { id, .. } => id.as_str(),
        };
        let parser = registry::create_parser(parser_id)?;

        // Emit connecting status.
        let sid = session_id.to_string();
        let _ = app_handle.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: SessionStatus::Connecting,
                message: None,
            },
        );

        // Create command channel.
        let (tx, rx) = mpsc::channel::<WorkerCommand>();

        {
            let mut active = self.active_tx.lock().unwrap();
            active.insert(sid.clone(), tx);
        }

        // Spawn worker thread.
        let sid_clone = sid.clone();
        std::thread::spawn(move || {
            SessionWorker::run(sid_clone, app_handle, transport, parser, rx);
        });

        Ok(())
    }

    pub fn disconnect_session(&self, session_id: &str) -> Result<(), String> {
        let tx = {
            let mut active = self.active_tx.lock().unwrap();
            active.remove(session_id)
        };

        match tx {
            Some(tx) => {
                let _ = tx.send(WorkerCommand::Disconnect);
                Ok(())
            }
            None => Ok(()), // not connected
        }
    }

    // -- Send ---------------------------------------------------------------

    pub fn send_session_bytes(&self, session_id: &str, bytes: Vec<u8>) -> Result<(), String> {
        let active = self.active_tx.lock().unwrap();
        let tx = active
            .get(session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        tx.send(WorkerCommand::SendBytes(bytes))
            .map_err(|_| format!("Session {} worker is gone", session_id))
    }

    pub fn send_session_protocol_command(
        &self,
        request: ProtocolCommandRequest,
    ) -> Result<(), String> {
        let session_id = request.session_id.clone();
        let active = self.active_tx.lock().unwrap();
        let tx = active
            .get(&session_id)
            .ok_or_else(|| format!("Session {} is not connected", session_id))?;
        tx.send(WorkerCommand::SendProtocolCommand(request))
            .map_err(|_| format!("Session {} worker is gone", session_id))
    }

    pub fn send_session_text(
        &self,
        session_id: &str,
        text: &str,
    ) -> Result<(), String> {
        let bytes = text.as_bytes().to_vec();
        self.send_session_bytes(session_id, bytes)
    }

    pub fn send_session_hex(&self, session_id: &str, hex: &str) -> Result<(), String> {
        let hex = hex.replace(' ', "").replace('\n', "").replace('\r', "");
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
}

// ---------------------------------------------------------------------------
// Worker commands
// ---------------------------------------------------------------------------

enum WorkerCommand {
    SendBytes(Vec<u8>),
    SendProtocolCommand(ProtocolCommandRequest),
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
    cmd_rx: mpsc::Receiver<WorkerCommand>,
    running: bool,
    frame_id_counter: u64,
}

impl SessionWorker {
    fn run(
        session_id: String,
        app_handle: AppHandle,
        transport: Box<dyn crate::transport::Transport>,
        parser: Box<dyn ProtocolAdapter>,
        cmd_rx: mpsc::Receiver<WorkerCommand>,
    ) {
        let mut worker = SessionWorker {
            session_id,
            app_handle,
            transport,
            parser,
            cmd_rx,
            running: false,
            frame_id_counter: 0,
        };

        // Notify parser of connection.
        if let Err(e) = worker.parser.on_connect() {
            worker.emit_log(LogLevel::Error, format!("Parser on_connect failed: {}", e));
            worker.emit_status(SessionStatus::Error, Some(e));
            return;
        }

        // Emit connected.
        worker.emit_status(SessionStatus::Connected, None);
        worker.running = true;

        // Main loop.
        let mut rx_buf = vec![0u8; 4096];

        while worker.running {
            // Process commands.
            while let Ok(cmd) = worker.cmd_rx.try_recv() {
                match cmd {
                    WorkerCommand::SendBytes(data) => {
                        worker.handle_tx_bytes(&data);
                    }
                    WorkerCommand::SendProtocolCommand(request) => {
                        worker.handle_tx_protocol_command(request);
                    }
                    WorkerCommand::Disconnect => {
                        worker.running = false;
                        break;
                    }
                }
            }

            // Read from transport.
            match worker.transport.read(&mut rx_buf) {
                Ok(0) => {
                    // No data available — sleep briefly.
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Ok(n) => {
                    let ts = now_millis();
                    let data = &rx_buf[..n];

                    // Emit raw RX frame preview.
                    worker.emit_raw_frame(RawDirection::Rx, data, ts);

                    // Feed to protocol adapter.
                    let output = worker.parser.on_rx(data, ts);
                    worker.emit_protocol_output(output);
                }
                Err(e) => {
                    let kind = e.kind();
                    if kind == std::io::ErrorKind::WouldBlock
                        || kind == std::io::ErrorKind::TimedOut
                    {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    } else {
                        worker.emit_status(
                            SessionStatus::Error,
                            Some(format!("Transport read error: {}", e)),
                        );
                        worker.emit_log(
                            LogLevel::Error,
                            format!("Transport read error: {}", e),
                        );
                        worker.running = false;
                    }
                }
            }
        }

        // Cleanup.
        worker.parser.on_disconnect();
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

    fn handle_tx_bytes(&mut self, data: &[u8]) {
        let ts = now_millis();
        if let Err(e) = self.transport.write_all(data) {
            self.emit_log(
                LogLevel::Error,
                format!("TX write error: {}", e),
            );
            return;
        }
        let _ = self.transport.flush();

        // Emit raw TX frame preview.
        self.emit_raw_frame(RawDirection::Tx, data, ts);

        // Also feed TX bytes to the parser (some parsers may track their own TX).
        let output = self.parser.on_rx(data, ts);
        self.emit_protocol_output(output);
    }

    fn handle_tx_protocol_command(&mut self, request: ProtocolCommandRequest) {
        match self.parser.build_tx(request.into()) {
            Ok(frames) => {
                for frame in &frames {
                    self.handle_tx_bytes(frame);
                }
            }
            Err(e) => {
                self.emit_log(
                    LogLevel::Error,
                    format!("Protocol command failed: {}", e),
                );
            }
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
        let _ = self.app_handle.emit(
            "session-logs",
            SessionLogEntry {
                session_id: self.session_id.clone(),
                timestamp_ms: now_millis(),
                level,
                message,
            },
        );
    }

    fn emit_raw_frame(&mut self, direction: RawDirection, data: &[u8], ts: u64) {
        self.frame_id_counter += 1;

        let text_preview = String::from_utf8_lossy(&data[..data.len().min(256)]).to_string();
        let hex_len = data.len().min(128);
        let hex_preview = data[..hex_len]
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect::<Vec<_>>()
            .join(" ");

        let truncated = data.len() > 256;

        let _ = self.app_handle.emit(
            "session-raw-frames",
            RawFrameEvent {
                session_id: self.session_id.clone(),
                frame_id: self.frame_id_counter.to_string(),
                timestamp_ms: ts,
                direction,
                size_bytes: data.len(),
                text_preview: Some(text_preview),
                hex_preview,
                truncated,
            },
        );
    }

    fn emit_protocol_output(&self, output: ProtocolOutput) {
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
                        ..c.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        if !output.channel_samples.is_empty() {
            let _ = self.app_handle.emit(
                "session-channel-samples",
                output
                    .channel_samples
                    .iter()
                    .map(|s| ChannelSample {
                        session_id: sid.clone(),
                        ..s.clone()
                    })
                    .collect::<Vec<_>>(),
            );
        }

        for log_entry in &output.logs {
            let _ = self.app_handle.emit(
                "session-logs",
                SessionLogEntry {
                    session_id: sid.clone(),
                    ..log_entry.clone()
                },
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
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
}
