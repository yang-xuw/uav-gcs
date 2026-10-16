use super::*;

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
