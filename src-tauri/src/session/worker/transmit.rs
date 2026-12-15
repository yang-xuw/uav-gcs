use super::*;
use crate::session::manager::{REPEAT_SEND_MAX_COUNT, REPEAT_SEND_MAX_INTERVAL_MS};
use serde::Deserialize;

const MAX_CONSOLE_WRITE_BYTES: usize = 32 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalWrite {
    bytes: Vec<u8>,
    peer_connected_at_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConsoleRepeat {
    run_id: u64,
    count: u64,
    interval_ms: u64,
    #[serde(flatten)]
    write: TerminalWrite,
}

pub(super) enum ConsoleTarget {
    Stream,
    Peer { id: String, connected_at_ms: u64 },
}

impl SessionWorker {
    pub(super) fn handle_tx_bytes(&mut self, data: &[u8]) -> Result<(), String> {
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
    pub(super) fn handle_tx_protocol_command(
        &mut self,
        request: ProtocolCommandRequest,
    ) -> Result<(), String> {
        match request.command_id.as_str() {
            "terminal.write" => return self.handle_terminal_write(request),
            "console.write" | "console.repeat.start" | "console.repeat.stop" => {
                return self.handle_console_command(request)
            }
            _ => {}
        }
        if let Some(connected_at) = request
            .payload
            .as_ref()
            .and_then(|payload| payload.get("peerConnectedAtMs"))
        {
            let id = request
                .peer_id
                .as_deref()
                .ok_or("Select a peer for this command")?;
            let connected_at = connected_at
                .as_u64()
                .ok_or("Invalid peer connection timestamp")?;
            require_peer_incarnation(&self.peers, id, connected_at)?;
        }
        let peers = self.transport.peers();
        if peers.is_empty() {
            if let Some(peer_id) = request.peer_id.as_deref() {
                return Err(format!("Peer {} is not connected", peer_id));
            }
            return self.handle_tx_protocol_command_for_default(request);
        }

        let selected_peers = protocol_targets(peers, request.peer_id.as_deref())?;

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

    fn handle_terminal_write(&mut self, request: ProtocolCommandRequest) -> Result<(), String> {
        if self.parser_id != "terminal" || request.generation.is_none() {
            return Err("Select a live Terminal connection and its current generation".into());
        }
        let write: TerminalWrite = serde_json::from_value(request.payload.unwrap_or_default())
            .map_err(|error| format!("Invalid Terminal payload: {error}"))?;
        if write.bytes.is_empty() || write.bytes.len() > 16 * 1024 {
            return Err("Terminal writes require 1 to 16384 bytes".into());
        }
        match (request.peer_id.as_deref(), write.peer_connected_at_ms) {
            (Some(id), Some(connected_at)) => {
                let peer = require_peer_incarnation(&self.peers, id, connected_at)?.clone();
                self.handle_tx_bytes_to_peer(&peer, &write.bytes)
            }
            (None, None) if self.transport.peers().is_empty() => self.handle_tx_bytes(&write.bytes),
            _ => Err("Select an explicit connected Terminal peer".into()),
        }
    }

    fn handle_console_command(&mut self, request: ProtocolCommandRequest) -> Result<(), String> {
        if request.generation.is_none() {
            return Err("Select the current Console connection generation".into());
        }
        let payload = request.payload.unwrap_or_default();
        if request.command_id == "console.repeat.stop" {
            let run_id = payload
                .get("runId")
                .and_then(serde_json::Value::as_u64)
                .filter(|id| {
                    self.repeat_send
                        .as_ref()
                        .is_some_and(|state| state.run_id == *id)
                })
                .ok_or("The selected repeat transmission is no longer running")?;
            self.stop_repeat_send(run_id);
            return Ok(());
        }
        if !matches!(self.parser_id.as_str(), "raw" | "line-csv") {
            return Err("Select a Raw or Line CSV Console connection".into());
        }
        if self.repeat_send.is_some() {
            return Err("A repeat transmission is already running".into());
        }

        if request.command_id == "console.repeat.start" {
            let repeat: ConsoleRepeat = serde_json::from_value(payload)
                .map_err(|error| format!("Invalid Console repeat request: {error}"))?;
            let target = self.console_target(request.peer_id, &repeat.write)?;
            // Count 0 repeats until stopped, as in the Console panel.
            if repeat.run_id == 0
                || repeat.count == 1
                || repeat.count > REPEAT_SEND_MAX_COUNT
                || !(1..=REPEAT_SEND_MAX_INTERVAL_MS).contains(&repeat.interval_ms)
            {
                return Err("Invalid Console repeat run, count or interval".into());
            }
            return self.start_repeat_send(
                repeat.write.bytes,
                (repeat.count > 0).then_some(repeat.count),
                Duration::from_millis(repeat.interval_ms),
                repeat.run_id,
                Some(target),
            );
        }

        let write: TerminalWrite = serde_json::from_value(payload)
            .map_err(|error| format!("Invalid Console payload: {error}"))?;
        let target = self.console_target(request.peer_id, &write)?;
        self.write_console_target(&target, &write.bytes)
    }

    fn console_target(
        &self,
        peer_id: Option<String>,
        write: &TerminalWrite,
    ) -> Result<ConsoleTarget, String> {
        if write.bytes.is_empty() || write.bytes.len() > MAX_CONSOLE_WRITE_BYTES {
            return Err(format!(
                "Console writes require 1 to {MAX_CONSOLE_WRITE_BYTES} bytes"
            ));
        }
        match (peer_id, write.peer_connected_at_ms) {
            (Some(id), Some(connected_at_ms)) => {
                require_peer_incarnation(&self.peers, &id, connected_at_ms)?;
                Ok(ConsoleTarget::Peer {
                    id,
                    connected_at_ms,
                })
            }
            (None, None) if self.transport.peers().is_empty() => Ok(ConsoleTarget::Stream),
            _ => Err("Select an explicit connected Console peer".into()),
        }
    }

    pub(super) fn write_console_target(
        &mut self,
        target: &ConsoleTarget,
        bytes: &[u8],
    ) -> Result<(), String> {
        match target {
            ConsoleTarget::Stream if self.transport.peers().is_empty() => {
                self.handle_tx_bytes(bytes)
            }
            ConsoleTarget::Stream => Err("Select an explicit connected Console peer".into()),
            ConsoleTarget::Peer {
                id,
                connected_at_ms,
            } => {
                let peer = require_peer_incarnation(&self.peers, id, *connected_at_ms)?.clone();
                self.handle_tx_bytes_to_peer(&peer, bytes)?;
                if let Some(parser) = self.peer_parsers.get_mut(id) {
                    let output = parser.on_rx(bytes, now_millis());
                    self.emit_protocol_output_for_peer(output, Some(&peer));
                }
                Ok(())
            }
        }
    }

    pub(super) fn handle_tx_protocol_command_for_default(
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
    pub(super) fn handle_tx_bytes_to_peer(
        &mut self,
        peer: &TransportPeer,
        data: &[u8],
    ) -> Result<(), String> {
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
}

fn require_peer_incarnation<'a>(
    peers: &'a HashMap<String, WorkerPeerState>,
    id: &str,
    connected_at: u64,
) -> Result<&'a TransportPeer, String> {
    peers
        .get(id)
        .filter(|peer| peer.connected && peer.connected_at_ms == connected_at)
        .map(|peer| &peer.info)
        .ok_or_else(|| format!("Peer {id} changed or disconnected"))
}

/// Protocol operations require one unambiguous source. Raw byte broadcasts are
/// handled separately by the transport and never inferred for device commands.
fn protocol_targets(
    peers: Vec<TransportPeer>,
    peer_id: Option<&str>,
) -> Result<Vec<TransportPeer>, String> {
    if let Some(id) = peer_id {
        let peer = peers
            .into_iter()
            .find(|peer| peer.id == id)
            .ok_or_else(|| format!("Peer {id} is not connected"))?;
        return Ok(vec![peer]);
    }
    if peers.len() > 1 {
        return Err("Select a peer before sending a protocol command".into());
    }
    Ok(peers)
}

#[cfg(test)]
#[path = "../../../../test/rust/session/worker/transmit.rs"]
mod tests;
