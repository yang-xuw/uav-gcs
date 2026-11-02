//! Log transfer reassembly, retries, progress and completion.
use super::*;

#[derive(Default)]
pub(super) struct LogDownloadState {
    pub(super) log_id: u32,
    pub(super) expected_size: u64,
    pub(super) file: Option<File>,
    pub(super) final_path: Option<PathBuf>,
    pub(super) temp_path: Option<PathBuf>,
    pub(super) missing: Vec<ByteRange>,
    pub(super) received: u64,
    pub(super) last_progress_ms: u64,
    pub(super) last_progress_emit_ms: u64,
    pub(super) last_progress_emit_received: u64,
    pub(super) retry_count: u32,
    pub(super) active: bool,
    pub(super) cancelled: bool,
    pub(super) requests_sent: u32,
    pub(super) io_error: Option<String>,
    pub(super) pending_progress: Option<RemoteLogDownloadProgress>,
}

impl MavlinkAdapter {
    pub(super) fn handle_download(&mut self, log_id: u32) -> Result<Vec<Vec<u8>>, String> {
        let (target_system, target_component) = self
            .log_target()
            .ok_or_else(|| "No HEARTBEAT target — cannot download".to_string())?;

        if self.catalog.listing {
            return Err("Catalog refresh is still in progress".into());
        }
        if self.download.active {
            return Err("A download is already active".into());
        }
        if self.deletion.batch.is_some() {
            return Err("Cannot download while log deletion is active".into());
        }

        // Look up the log in the catalog.
        let entry = self
            .catalog
            .entries
            .get(&log_id)
            .ok_or_else(|| format!("Log {} not found in catalog", log_id))?;

        if entry.size_bytes == 0 {
            return Err(format!("Log {} has zero size", log_id));
        }

        // Initialize download state.
        let size = entry.size_bytes;
        self.prepare_download_file(log_id, size)?;
        self.download.log_id = log_id;
        self.download.expected_size = size;
        self.download.missing = vec![ByteRange {
            start: 0,
            end: size,
        }];
        self.download.received = 0;
        let now = now_millis();
        self.download.last_progress_ms = now;
        self.download.last_progress_emit_ms = now;
        self.download.last_progress_emit_received = 0;
        self.download.retry_count = 0;
        self.download.active = true;
        self.download.cancelled = false;
        self.download.requests_sent = 1;
        self.download.io_error = None;

        // Emit "downloading" progress.
        self.download.pending_progress = Some(RemoteLogDownloadProgress {
            system_id: self.log_target().map(|target| target.0),
            component_id: self.log_target().map(|target| target.1),
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: RemoteLogDownloadState::Downloading,
            expected_size_bytes: size,
            received_size_bytes: 0,
            missing_ranges: self.download.missing.clone(),
            local_path: None,
            message: None,
        });

        // Send initial LOG_REQUEST_DATA for the full file.
        let msg =
            MavMessage::LOG_REQUEST_DATA(mavlink::dialects::ardupilotmega::LOG_REQUEST_DATA_DATA {
                target_system,
                target_component,
                id: log_id as u16,
                ofs: 0,
                count: log_request_count(size),
            });
        Ok(vec![serialize_message(&msg)])
    }
    pub(super) fn handle_cancel(&mut self) -> Result<Vec<Vec<u8>>, String> {
        if !self.download.active {
            return Err("No active download to cancel".into());
        }
        self.download.cancelled = true;
        Ok(vec![])
    }
    pub(super) fn handle_log_data(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::LOG_DATA_DATA,
    ) {
        if !self.download.active {
            return;
        }
        if msg.id as u32 != self.download.log_id {
            return;
        }

        // count == 0 means end of current transfer attempt.
        if msg.count == 0 {
            self.download.last_progress_ms = 0;
            return;
        }

        // Reject invalid count.
        if msg.count > 90 {
            return;
        }

        let ofs = msg.ofs as u64;
        let count = msg.count as u64;
        let expected = self.download.expected_size;

        // Reject out-of-bounds offset.
        if ofs >= expected {
            return;
        }

        // Clamp write to file size.
        let write_end = (ofs + count).min(expected);
        let write_len = (write_end - ofs) as usize;

        let src_data = &msg.data[..write_len];
        if let Some(file) = self.download.file.as_mut() {
            if let Err(err) = file
                .seek(SeekFrom::Start(ofs))
                .and_then(|_| file.write_all(src_data))
            {
                self.download.io_error = Some(format!("Failed to write log data: {}", err));
                return;
            }
        } else {
            self.download.io_error = Some("Download file is not open".into());
            return;
        }

        // Update received count and missing ranges.
        let prev_received = self.download.received;
        self.update_missing_ranges(ofs, write_end);
        self.update_received_bytes();

        if self.download.received > prev_received {
            self.download.last_progress_ms = now_millis();
            self.download.retry_count = 0;
            self.maybe_queue_download_progress(RemoteLogDownloadState::Downloading);
        }
    }
    pub(super) fn update_missing_ranges(&mut self, filled_start: u64, filled_end: u64) {
        let mut new_missing = Vec::new();
        for range in &self.download.missing {
            if filled_end <= range.start || filled_start >= range.end {
                // No overlap.
                new_missing.push(range.clone());
            } else if filled_start <= range.start && filled_end >= range.end {
                // Fully covered — discard this range.
            } else if filled_start <= range.start {
                // Covered front.
                new_missing.push(ByteRange {
                    start: filled_end,
                    end: range.end,
                });
            } else if filled_end >= range.end {
                // Covered back.
                new_missing.push(ByteRange {
                    start: range.start,
                    end: filled_start,
                });
            } else {
                // Split.
                new_missing.push(ByteRange {
                    start: range.start,
                    end: filled_start,
                });
                new_missing.push(ByteRange {
                    start: filled_end,
                    end: range.end,
                });
            }
        }
        self.download.missing = new_missing;
    }
    pub(super) fn update_received_bytes(&mut self) {
        let mut covered: u64 = 0;
        let mut sorted = self.download.missing.clone();
        sorted.sort_by_key(|r| r.start);

        // Received = total - missing.
        for range in &sorted {
            covered += range.end - range.start;
        }
        self.download.received = self.download.expected_size.saturating_sub(covered);
    }
    pub(super) fn build_progress(
        &self,
        state: RemoteLogDownloadState,
    ) -> RemoteLogDownloadProgress {
        RemoteLogDownloadProgress {
            system_id: self.log_target().map(|target| target.0),
            component_id: self.log_target().map(|target| target.1),
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id: self.download.log_id,
            state,
            expected_size_bytes: self.download.expected_size,
            received_size_bytes: self.download.received,
            missing_ranges: self.download.missing.clone(),
            local_path: None,
            message: None,
        }
    }
    pub(super) fn queue_download_progress(&mut self, state: RemoteLogDownloadState) {
        let now = now_millis();
        self.download.last_progress_emit_ms = now;
        self.download.last_progress_emit_received = self.download.received;
        self.download.pending_progress = Some(self.build_progress(state));
    }
    pub(super) fn maybe_queue_download_progress(&mut self, state: RemoteLogDownloadState) {
        let now = now_millis();
        let time_due = now.saturating_sub(self.download.last_progress_emit_ms)
            >= DOWNLOAD_PROGRESS_EMIT_INTERVAL_MS;
        let byte_due = self
            .download
            .received
            .saturating_sub(self.download.last_progress_emit_received)
            >= DOWNLOAD_PROGRESS_EMIT_MIN_BYTES;

        if time_due || byte_due {
            self.queue_download_progress(state);
        }
    }
    pub(super) fn finalize_download_complete(&mut self, output: &mut ProtocolOutput) {
        let log_id = self.download.log_id;
        self.queue_request_end(output);

        match self.finalize_download_file(None) {
            Ok(local_path) => {
                let message = format!("Saved to {}", local_path);
                self.download.pending_progress = Some(RemoteLogDownloadProgress {
                    system_id: self.log_target().map(|target| target.0),
                    component_id: self.log_target().map(|target| target.1),
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id,
                    state: RemoteLogDownloadState::Complete,
                    expected_size_bytes: self.download.expected_size,
                    received_size_bytes: self.download.received,
                    missing_ranges: vec![],
                    local_path: Some(local_path),
                    message: Some(message),
                });

                output.logs.push(SessionLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: now_millis(),
                    level: LogLevel::Info,
                    message: format!(
                        "Download complete: {} ({} bytes)",
                        log_id, self.download.received
                    ),
                });
            }
            Err(err) => {
                self.download.pending_progress = Some(RemoteLogDownloadProgress {
                    system_id: self.log_target().map(|target| target.0),
                    component_id: self.log_target().map(|target| target.1),
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id,
                    state: RemoteLogDownloadState::Error,
                    expected_size_bytes: self.download.expected_size,
                    received_size_bytes: self.download.received,
                    missing_ranges: vec![],
                    local_path: None,
                    message: Some(format!("Download complete but save failed: {}", err)),
                });

                output.logs.push(SessionLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: now_millis(),
                    level: LogLevel::Error,
                    message: format!(
                        "Download complete but failed to save log {}: {}",
                        log_id, err
                    ),
                });
            }
        }

        self.cleanup_download();
    }
    pub(super) fn finalize_download_incomplete(
        &mut self,
        output: &mut ProtocolOutput,
        reason: &str,
        requested_state: RemoteLogDownloadState,
    ) {
        let log_id = self.download.log_id;
        let prefix_len = self.contiguous_prefix_len();
        let saveable_prefix = prefix_len >= MIN_PARTIAL_SAVEABLE_PREFIX_BYTES;

        self.queue_request_end(output);

        let (final_state, local_path, progress_message, log_level) = if saveable_prefix {
            match self.finalize_download_file(Some(prefix_len)) {
                Ok(path) => (
                    requested_state,
                    Some(path),
                    format!("{}; saved {}-byte contiguous prefix", reason, prefix_len),
                    LogLevel::Warn,
                ),
                Err(err) => (
                    RemoteLogDownloadState::Error,
                    None,
                    format!("Failed to save partial file: {}", err),
                    LogLevel::Error,
                ),
            }
        } else if matches!(requested_state, RemoteLogDownloadState::Cancelled) {
            (
                RemoteLogDownloadState::Cancelled,
                None,
                format!("{}; no usable contiguous prefix to save", reason),
                LogLevel::Warn,
            )
        } else {
            (
                RemoteLogDownloadState::Error,
                None,
                format!("{}; no usable contiguous prefix to save", reason),
                LogLevel::Error,
            )
        };

        self.download.pending_progress = Some(RemoteLogDownloadProgress {
            system_id: self.log_target().map(|target| target.0),
            component_id: self.log_target().map(|target| target.1),
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: final_state.clone(),
            expected_size_bytes: self.download.expected_size,
            received_size_bytes: self.download.received,
            missing_ranges: self.download.missing.clone(),
            local_path,
            message: Some(progress_message.clone()),
        });

        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: now_millis(),
            level: log_level,
            message: match final_state {
                RemoteLogDownloadState::Partial => format!(
                    "Download partial: {} ({} / {} bytes): {}",
                    log_id, self.download.received, self.download.expected_size, progress_message
                ),
                RemoteLogDownloadState::Cancelled => format!(
                    "Download cancelled: {} ({} / {} bytes): {}",
                    log_id, self.download.received, self.download.expected_size, progress_message
                ),
                RemoteLogDownloadState::Error => format!(
                    "Download failed: {} ({} / {} bytes): {}",
                    log_id, self.download.received, self.download.expected_size, progress_message
                ),
                _ => unreachable!(),
            },
        });

        self.cleanup_download();
    }
    pub(super) fn finalize_download_error(&mut self, output: &mut ProtocolOutput, error: String) {
        let log_id = self.download.log_id;
        self.queue_request_end(output);
        self.discard_temp_download();

        self.download.pending_progress = Some(RemoteLogDownloadProgress {
            system_id: self.log_target().map(|target| target.0),
            component_id: self.log_target().map(|target| target.1),
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: RemoteLogDownloadState::Error,
            expected_size_bytes: self.download.expected_size,
            received_size_bytes: self.download.received,
            missing_ranges: self.download.missing.clone(),
            local_path: None,
            message: Some(error.clone()),
        });

        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: now_millis(),
            level: LogLevel::Error,
            message: format!("Download failed: {}: {}", log_id, error),
        });

        self.cleanup_download();
    }
    pub(super) fn contiguous_prefix_len(&self) -> u64 {
        let mut sorted = self.download.missing.clone();
        sorted.sort_by_key(|range| range.start);
        if let Some(first_missing) = sorted.first() {
            return first_missing.start;
        }
        self.download.expected_size
    }
    pub(super) fn queue_request_end(&self, output: &mut ProtocolOutput) {
        if self.ftp.target.is_some() {
            return;
        }
        if let Some((sysid, component)) = self.log_target() {
            let end_msg = MavMessage::LOG_REQUEST_END(
                mavlink::dialects::ardupilotmega::LOG_REQUEST_END_DATA {
                    target_system: sysid,
                    target_component: component,
                },
            );
            output.pending_tx.push(serialize_message(&end_msg));
        }
    }
    pub(super) fn cleanup_download(&mut self) {
        self.download.active = false;
        self.download.cancelled = false;
        self.download.log_id = 0;
        self.download.expected_size = 0;
        self.discard_temp_download();
        self.download.missing.clear();
        self.download.received = 0;
        self.download.last_progress_ms = 0;
        self.download.last_progress_emit_ms = 0;
        self.download.last_progress_emit_received = 0;
        self.download.retry_count = 0;
        self.download.requests_sent = 0;
        self.download.io_error = None;
    }
}

pub(super) fn log_request_count(byte_count: u64) -> u32 {
    byte_count.min(u32::MAX as u64) as u32
}
