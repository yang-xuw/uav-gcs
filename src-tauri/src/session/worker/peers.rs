use super::*;

impl SessionWorker {
    pub(super) fn create_peer_parser(
        &self,
        _peer_id: &str,
    ) -> Result<Box<dyn ProtocolAdapter>, String> {
        let mut parser = registry::create_parser(&self.parser_id)?;
        if let Some(root) = &self.download_root {
            parser.set_download_root(root.clone());
        }
        parser.on_connect()?;
        Ok(parser)
    }
    pub(super) fn handle_peer_connected(&mut self, peer: TransportPeer) {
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
    pub(super) fn handle_peer_disconnected(&mut self, peer: &TransportPeer) {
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
    pub(super) fn mark_all_peers_disconnected(&mut self, timestamp_ms: u64) {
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
    pub(super) fn process_parser_idle(&mut self, timestamp_ms: u64) {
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
    pub(super) fn process_rx_for_peer(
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
    pub(super) fn note_peer_rx(
        &mut self,
        peer: &TransportPeer,
        byte_count: usize,
        timestamp_ms: u64,
    ) -> bool {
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
    pub(super) fn note_peer_tx(
        &mut self,
        peer: &TransportPeer,
        byte_count: usize,
        timestamp_ms: u64,
    ) {
        let state = self
            .peers
            .entry(peer.id.clone())
            .or_insert_with(|| WorkerPeerState::connected(peer.clone(), timestamp_ms));
        state.connected = true;
        state.tx_bytes = state.tx_bytes.saturating_add(byte_count as u64);
        state.last_tx_ms = Some(timestamp_ms);
    }
}
