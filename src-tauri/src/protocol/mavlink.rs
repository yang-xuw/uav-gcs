use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use mavlink::dialects::ardupilotmega::MavMessage;
use mavlink::Message;
use mavlink::{MAVLinkV2MessageRaw, MavFrame, MavHeader, MavlinkVersion};

use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};
use crate::session::types::{
    ByteRange, ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel,
    MavlinkParameterValueEvent, RemoteLogDownloadProgress, RemoteLogDownloadState, RemoteLogEntry,
    SessionLogEntry,
};

// ---------------------------------------------------------------------------
// Remote-log timeouts and budgets (per plan §11)
// ---------------------------------------------------------------------------

/// Catalog inactivity timeout (ms) — after last LOG_ENTRY, wait this long.
const CATALOG_TIMEOUT_MS: u64 = 750;
/// Download stall timeout (ms) — if no new data, retry missing ranges.
const DOWNLOAD_STALL_TIMEOUT_MS: u64 = 1000;
/// Maximum retry rounds before giving up.
const MAX_RETRY_ROUNDS: u32 = 5;
/// Minimum contiguous prefix required for a saved partial HLOG to be potentially openable.
const MIN_HLOG_SAVEABLE_PREFIX_BYTES: usize = 32;

// ---------------------------------------------------------------------------
// MAVLink protocol adapter
// ---------------------------------------------------------------------------

/// Known remote log entry collected during catalog refresh.
#[derive(Debug, Clone)]
struct CollectedLogEntry {
    log_id: u32,
    size_bytes: u64,
    num_logs: u32,
    last_log_num: u32,
}

pub struct MavlinkAdapter {
    /// Accumulated raw bytes not yet processed into complete frames.
    rx_buf: Vec<u8>,
    /// Set of channel keys already emitted as descriptors.
    known_channels: std::collections::HashSet<String>,

    // -- Remote-log: HEARTBEAT target ----------------------------------------
    /// System id from the most recent HEARTBEAT.
    target_system: Option<u8>,

    // -- Remote-log: catalog state -------------------------------------------
    /// Collected entries during listing, keyed by log id.
    catalog_entries: HashMap<u32, CollectedLogEntry>,
    /// When the catalog listing started (ms).
    catalog_start_ms: u64,
    /// When the last LOG_ENTRY was received (ms).
    catalog_last_entry_ms: u64,
    /// Whether a catalog refresh is in progress.
    catalog_listing: bool,
    /// Whether the current catalog includes a valid entry.
    catalog_has_entries: bool,
    /// Catalog snapshot already emitted to frontend (prevents duplicate emits).
    catalog_emitted: bool,

    // -- Remote-log: download state ------------------------------------------
    /// Active download log id (0 if idle).
    download_log_id: u32,
    /// Expected total size.
    download_expected_size: u64,
    /// Reassembly buffer.
    download_buffer: Vec<u8>,
    /// Missing byte ranges `[start, end)`.
    download_missing: Vec<ByteRange>,
    /// Total unique bytes received so far.
    download_received: u64,
    /// Timestamp of last unique-byte arrival.
    download_last_progress_ms: u64,
    /// Retry rounds used so far.
    download_retry_count: u32,
    /// Whether the download is active.
    download_active: bool,
    /// Whether to cancel on next idle tick.
    download_cancelled: bool,
    /// Number of LOG_REQUEST_DATA sent so far.
    download_requests_sent: u32,

    // -- Remote-log: output buffering ----------------------------------------
    /// Whether a full catalog snapshot needs to be emitted.
    pending_catalog_emit: bool,
    /// Pending download progress event.
    pending_download_progress: Option<RemoteLogDownloadProgress>,

    // -- Remote-log: save path -----------------------------------------------
    download_root: Option<PathBuf>,
}

impl MavlinkAdapter {
    pub fn new() -> Self {
        Self {
            rx_buf: Vec::with_capacity(4096),
            known_channels: std::collections::HashSet::new(),
            target_system: None,
            catalog_entries: HashMap::new(),
            catalog_start_ms: 0,
            catalog_last_entry_ms: 0,
            catalog_listing: false,
            catalog_has_entries: false,
            catalog_emitted: false,
            download_log_id: 0,
            download_expected_size: 0,
            download_buffer: Vec::new(),
            download_missing: Vec::new(),
            download_received: 0,
            download_last_progress_ms: 0,
            download_retry_count: 0,
            download_active: false,
            download_cancelled: false,
            download_requests_sent: 0,
            pending_catalog_emit: false,
            pending_download_progress: None,
            download_root: None,
        }
    }

    // -- Command handlers (called from build_tx) -----------------------------

    fn handle_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot refresh catalog".to_string())?;

        if self.catalog_listing {
            return Err("Catalog refresh already in progress".into());
        }
        if self.download_active {
            return Err("Cannot refresh catalog while a download is active".into());
        }

        // Reset catalog state.
        self.catalog_entries.clear();
        self.catalog_listing = true;
        self.catalog_has_entries = false;
        self.catalog_emitted = false;
        self.catalog_start_ms = now_millis();
        self.catalog_last_entry_ms = 0;
        self.pending_download_progress =
            Some(self.build_catalog_progress(RemoteLogDownloadState::Listing, None));

        // Send LOG_REQUEST_LIST.
        let msg =
            MavMessage::LOG_REQUEST_LIST(mavlink::dialects::ardupilotmega::LOG_REQUEST_LIST_DATA {
                target_system,
                target_component: 0,
                start: 0,
                end: 0xFFFF,
            });
        Ok(vec![serialize_message(&msg)])
    }

    fn handle_download(&mut self, log_id: u32) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot download".to_string())?;

        if self.catalog_listing {
            return Err("Catalog refresh is still in progress".into());
        }
        if self.download_active {
            return Err("A download is already active".into());
        }

        // Look up the log in the catalog.
        let entry = self
            .catalog_entries
            .get(&log_id)
            .ok_or_else(|| format!("Log {} not found in catalog", log_id))?;

        if entry.size_bytes == 0 {
            return Err(format!("Log {} has zero size", log_id));
        }

        // Initialize download state.
        let size = entry.size_bytes;
        self.download_log_id = log_id;
        self.download_expected_size = size;
        self.download_buffer = vec![0u8; size as usize];
        self.download_missing = vec![ByteRange {
            start: 0,
            end: size,
        }];
        self.download_received = 0;
        self.download_last_progress_ms = now_millis();
        self.download_retry_count = 0;
        self.download_active = true;
        self.download_cancelled = false;
        self.download_requests_sent = 1;

        // Emit "downloading" progress.
        self.pending_download_progress = Some(RemoteLogDownloadProgress {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: RemoteLogDownloadState::Downloading,
            expected_size_bytes: size,
            received_size_bytes: 0,
            missing_ranges: self.download_missing.clone(),
            local_path: None,
            message: None,
        });

        // Send initial LOG_REQUEST_DATA for the full file.
        let msg =
            MavMessage::LOG_REQUEST_DATA(mavlink::dialects::ardupilotmega::LOG_REQUEST_DATA_DATA {
                target_system,
                target_component: 0,
                id: log_id as u16,
                ofs: 0,
                count: size as u32,
            });
        Ok(vec![serialize_message(&msg)])
    }

    fn handle_cancel(&mut self) -> Result<Vec<Vec<u8>>, String> {
        if !self.download_active {
            return Err("No active download to cancel".into());
        }
        self.download_cancelled = true;
        Ok(vec![])
    }

    fn handle_param_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot request parameters".to_string())?;

        let msg = MavMessage::PARAM_REQUEST_LIST(
            mavlink::dialects::ardupilotmega::PARAM_REQUEST_LIST_DATA {
                target_system,
                target_component: 0,
            },
        );
        Ok(vec![serialize_message(&msg)])
    }

    // -- Record handling ----------------------------------------------------

    fn handle_heartbeat(
        &mut self,
        _msg: &mavlink::dialects::ardupilotmega::HEARTBEAT_DATA,
        header: &MavHeader,
    ) {
        self.target_system = Some(header.system_id);
    }

    fn handle_log_entry(&mut self, msg: &mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA) {
        if !self.catalog_listing {
            return;
        }

        // Explicit empty catalog.
        if msg.num_logs == 0 && msg.size == 0 {
            self.catalog_has_entries = false;
            self.catalog_listing = false;
            self.pending_catalog_emit = true;
            return;
        }

        // Collect by id (latest wins).
        self.catalog_entries.insert(
            msg.id as u32,
            CollectedLogEntry {
                log_id: msg.id as u32,
                size_bytes: msg.size as u64,
                num_logs: msg.num_logs as u32,
                last_log_num: msg.last_log_num as u32,
            },
        );
        self.catalog_has_entries = true;
        self.catalog_last_entry_ms = now_millis();

        // Check num_logs distinct completion.
        if self.catalog_entries.len() >= msg.num_logs as usize {
            self.catalog_listing = false;
            self.pending_catalog_emit = true;
        }
    }

    fn handle_param_value(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::PARAM_VALUE_DATA,
        header: &MavHeader,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        let name = msg.param_id.to_str().unwrap_or("").trim().to_string();
        if name.is_empty() {
            return;
        }

        output.mavlink_params.push(MavlinkParameterValueEvent {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            name,
            value: msg.param_value as f64,
            param_type: format!("{:?}", msg.param_type),
            param_index: msg.param_index,
            param_count: msg.param_count,
            timestamp_ms,
            system_id: header.system_id,
            component_id: header.component_id,
        });
    }

    fn handle_log_data(&mut self, msg: &mavlink::dialects::ardupilotmega::LOG_DATA_DATA) {
        if !self.download_active {
            return;
        }
        if msg.id as u32 != self.download_log_id {
            return;
        }

        // count == 0 means end of current transfer attempt.
        if msg.count == 0 {
            self.download_last_progress_ms = 0;
            return;
        }

        // Reject invalid count.
        if msg.count > 90 {
            return;
        }

        let ofs = msg.ofs as u64;
        let count = msg.count as u64;
        let expected = self.download_expected_size;

        // Reject out-of-bounds offset.
        if ofs >= expected {
            return;
        }

        // Clamp write to file size.
        let write_end = (ofs + count).min(expected);
        let write_len = (write_end - ofs) as usize;

        // Copy data into reassembly buffer.
        let buf_ofs = ofs as usize;
        let buf_end = buf_ofs + write_len;
        let src_data = &msg.data[..write_len];
        self.download_buffer[buf_ofs..buf_end].copy_from_slice(src_data);

        // Update received count and missing ranges.
        let prev_received = self.download_received;
        self.update_missing_ranges(ofs, write_end);
        self.update_received_bytes();

        if self.download_received > prev_received {
            self.download_last_progress_ms = now_millis();
            self.pending_download_progress =
                Some(self.build_progress(RemoteLogDownloadState::Downloading));
        }
    }

    // -- Missing-range management -------------------------------------------

    fn update_missing_ranges(&mut self, filled_start: u64, filled_end: u64) {
        let mut new_missing = Vec::new();
        for range in &self.download_missing {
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
        self.download_missing = new_missing;
    }

    fn update_received_bytes(&mut self) {
        let mut covered: u64 = 0;
        let mut sorted = self.download_missing.clone();
        sorted.sort_by_key(|r| r.start);

        // Received = total - missing.
        for range in &sorted {
            covered += range.end - range.start;
        }
        self.download_received = self.download_expected_size.saturating_sub(covered);
    }

    fn build_catalog_progress(
        &self,
        state: RemoteLogDownloadState,
        message: Option<String>,
    ) -> RemoteLogDownloadProgress {
        RemoteLogDownloadProgress {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id: 0,
            state,
            expected_size_bytes: 0,
            received_size_bytes: 0,
            missing_ranges: vec![],
            local_path: None,
            message,
        }
    }

    fn build_progress(&self, state: RemoteLogDownloadState) -> RemoteLogDownloadProgress {
        RemoteLogDownloadProgress {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id: self.download_log_id,
            state,
            expected_size_bytes: self.download_expected_size,
            received_size_bytes: self.download_received,
            missing_ranges: self.download_missing.clone(),
            local_path: None,
            message: None,
        }
    }

    // -- Idle-time processing ------------------------------------------------

    fn process_idle(&mut self) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();

        // Catalog completion timeout.
        if self.catalog_listing && self.catalog_has_entries && self.catalog_last_entry_ms > 0 {
            let elapsed = now_millis().saturating_sub(self.catalog_last_entry_ms);
            if elapsed >= CATALOG_TIMEOUT_MS {
                self.catalog_listing = false;
                self.pending_catalog_emit = true;
            }
        }

        // Catalog listing timeout (no entries at all).
        if self.catalog_listing && !self.catalog_has_entries && self.catalog_start_ms > 0 {
            let elapsed = now_millis().saturating_sub(self.catalog_start_ms);
            if elapsed >= CATALOG_TIMEOUT_MS * 2 {
                // No entries and no explicit empty — treat as error.
                self.catalog_listing = false;
                output.remote_log_catalog_changed = true;
                output.logs.push(SessionLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: now_millis(),
                    level: LogLevel::Error,
                    message: "Catalog refresh timed out with no response".into(),
                });
                self.pending_download_progress = Some(self.build_catalog_progress(
                    RemoteLogDownloadState::Error,
                    Some("Catalog refresh timed out".into()),
                ));
            }
        }

        // Emit pending catalog.
        if self.pending_catalog_emit {
            self.pending_catalog_emit = false;
            self.catalog_emitted = true;
            let mut entries: Vec<RemoteLogEntry> = self
                .catalog_entries
                .values()
                .map(|e| RemoteLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id: e.log_id,
                    file_name: format!("LOG{:05}.hlog", e.log_id),
                    size_bytes: e.size_bytes,
                    num_logs: e.num_logs,
                    last_log_num: e.last_log_num,
                })
                .collect();
            entries.sort_by_key(|entry| std::cmp::Reverse(entry.log_id)); // newest first
            output.remote_log_catalog_changed = true;
            output.remote_log_catalog = entries;
            self.pending_download_progress =
                Some(self.build_catalog_progress(RemoteLogDownloadState::Idle, None));
        }

        // Download timeout and retry.
        if self.download_active && !self.download_cancelled {
            let elapsed = now_millis().saturating_sub(self.download_last_progress_ms);

            if self.download_missing.is_empty() {
                // All data received — complete.
                self.finalize_download_complete(&mut output);
            } else if elapsed >= DOWNLOAD_STALL_TIMEOUT_MS {
                if self.download_retry_count >= MAX_RETRY_ROUNDS {
                    // Retries exhausted — save partial.
                    self.finalize_download_incomplete(
                        &mut output,
                        "Retry budget exhausted",
                        RemoteLogDownloadState::Partial,
                    );
                } else {
                    // Retry first missing range.
                    self.download_retry_count += 1;
                    self.download_last_progress_ms = now_millis();

                    if let Some(range) = self.download_missing.first() {
                        let target_system = self.target_system.unwrap_or(1);
                        let msg = MavMessage::LOG_REQUEST_DATA(
                            mavlink::dialects::ardupilotmega::LOG_REQUEST_DATA_DATA {
                                target_system,
                                target_component: 0,
                                id: self.download_log_id as u16,
                                ofs: range.start as u32,
                                count: (range.end - range.start) as u32,
                            },
                        );
                        self.download_requests_sent += 1;
                        output.pending_tx.push(serialize_message(&msg));

                        output.logs.push(SessionLogEntry {
                            session_id: String::new(),
                            peer_id: None,
                            peer_addr: None,
                            timestamp_ms: now_millis(),
                            level: LogLevel::Info,
                            message: format!(
                                "Retry {}/{}: requesting offset {}-{}",
                                self.download_retry_count, MAX_RETRY_ROUNDS, range.start, range.end
                            ),
                        });

                        self.pending_download_progress =
                            Some(self.build_progress(RemoteLogDownloadState::Retrying));
                    }
                }
            }
        }

        // Cancel handling.
        if self.download_active && self.download_cancelled {
            self.download_cancelled = false; // consume the flag
            if self.download_received > 0 {
                self.finalize_download_incomplete(
                    &mut output,
                    "Cancelled by user",
                    RemoteLogDownloadState::Cancelled,
                );
            } else {
                let log_id = self.download_log_id;
                let expected_size = self.download_expected_size;
                self.cleanup_download();
                self.pending_download_progress = Some(RemoteLogDownloadProgress {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id,
                    state: RemoteLogDownloadState::Cancelled,
                    expected_size_bytes: expected_size,
                    received_size_bytes: 0,
                    missing_ranges: vec![],
                    local_path: None,
                    message: Some("Download cancelled".into()),
                });
            }
        }

        // Emit pending download progress.
        if let Some(progress) = self.pending_download_progress.take() {
            output.remote_log_progress.push(progress);
        }

        output
    }

    fn finalize_download_complete(&mut self, output: &mut ProtocolOutput) {
        let log_id = self.download_log_id;
        self.queue_request_end(output);

        match self.save_download(".hlog", self.download_buffer.len()) {
            Ok(local_path) => {
                self.pending_download_progress = Some(RemoteLogDownloadProgress {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id,
                    state: RemoteLogDownloadState::Complete,
                    expected_size_bytes: self.download_expected_size,
                    received_size_bytes: self.download_received,
                    missing_ranges: vec![],
                    local_path: Some(local_path),
                    message: None,
                });

                output.logs.push(SessionLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: now_millis(),
                    level: LogLevel::Info,
                    message: format!(
                        "Download complete: {} ({} bytes)",
                        log_id, self.download_received
                    ),
                });
            }
            Err(err) => {
                self.pending_download_progress = Some(RemoteLogDownloadProgress {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id,
                    state: RemoteLogDownloadState::Error,
                    expected_size_bytes: self.download_expected_size,
                    received_size_bytes: self.download_received,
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

    fn finalize_download_incomplete(
        &mut self,
        output: &mut ProtocolOutput,
        reason: &str,
        requested_state: RemoteLogDownloadState,
    ) {
        let log_id = self.download_log_id;
        let prefix_len = self.contiguous_prefix_len();
        let saveable_prefix = prefix_len >= MIN_HLOG_SAVEABLE_PREFIX_BYTES;

        self.queue_request_end(output);

        let (final_state, local_path, progress_message, log_level) = if saveable_prefix {
            match self.save_download(".partial.hlog", prefix_len) {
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
                format!("{}; no usable HLOG prefix to save", reason),
                LogLevel::Warn,
            )
        } else {
            (
                RemoteLogDownloadState::Error,
                None,
                format!("{}; no usable HLOG prefix to save", reason),
                LogLevel::Error,
            )
        };

        self.pending_download_progress = Some(RemoteLogDownloadProgress {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: final_state.clone(),
            expected_size_bytes: self.download_expected_size,
            received_size_bytes: self.download_received,
            missing_ranges: self.download_missing.clone(),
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
                    log_id, self.download_received, self.download_expected_size, progress_message
                ),
                RemoteLogDownloadState::Cancelled => format!(
                    "Download cancelled: {} ({} / {} bytes): {}",
                    log_id, self.download_received, self.download_expected_size, progress_message
                ),
                RemoteLogDownloadState::Error => format!(
                    "Download failed: {} ({} / {} bytes): {}",
                    log_id, self.download_received, self.download_expected_size, progress_message
                ),
                _ => unreachable!(),
            },
        });

        self.cleanup_download();
    }

    fn contiguous_prefix_len(&self) -> usize {
        let mut sorted = self.download_missing.clone();
        sorted.sort_by_key(|range| range.start);
        if let Some(first_missing) = sorted.first() {
            return usize::try_from(first_missing.start).unwrap_or(self.download_buffer.len());
        }
        self.download_buffer.len()
    }

    fn queue_request_end(&self, output: &mut ProtocolOutput) {
        if let Some(sysid) = self.target_system {
            let end_msg = MavMessage::LOG_REQUEST_END(
                mavlink::dialects::ardupilotmega::LOG_REQUEST_END_DATA {
                    target_system: sysid,
                    target_component: 0,
                },
            );
            output.pending_tx.push(serialize_message(&end_msg));
        }
    }

    fn cleanup_download(&mut self) {
        self.download_active = false;
        self.download_cancelled = false;
        self.download_log_id = 0;
        self.download_expected_size = 0;
        self.download_buffer.clear();
        self.download_missing.clear();
        self.download_received = 0;
        self.download_last_progress_ms = 0;
        self.download_retry_count = 0;
        self.download_requests_sent = 0;
    }

    // -- File save -----------------------------------------------------------

    fn save_download(&self, suffix: &str, byte_len: usize) -> Result<String, String> {
        let root = self
            .download_root
            .as_ref()
            .ok_or_else(|| "Download directory is not configured".to_string())?;
        let file_name = format!("LOG{:05}{}", self.download_log_id, suffix);
        let path = root.join(&file_name);

        if byte_len > self.download_buffer.len() {
            return Err(format!(
                "Requested save length {} exceeds buffer length {}",
                byte_len,
                self.download_buffer.len()
            ));
        }

        std::fs::create_dir_all(root)
            .map_err(|e| format!("Failed to create download dir {:?}: {}", root, e))?;

        if let Err(e) = std::fs::write(&path, &self.download_buffer[..byte_len]) {
            return Err(format!("Failed to save download to {:?}: {}", path, e));
        }

        Ok(path.to_string_lossy().to_string())
    }
}

// ---------------------------------------------------------------------------
// ProtocolAdapter impl
// ---------------------------------------------------------------------------

impl ProtocolAdapter for MavlinkAdapter {
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();

        self.rx_buf.extend_from_slice(bytes);

        loop {
            let (frame_opt, consumed) = extract_frame(&self.rx_buf);

            if consumed == 0 {
                break;
            }

            if let Some(frame) = frame_opt {
                let ts = now_millis();
                let header = frame.header();
                let msg_name = frame.msg.message_name().to_string();
                let msg_key = format!("{}/{}/{}", msg_name, header.system_id, header.component_id);

                // -- Remote-log message handling -------------------------
                match &frame.msg {
                    MavMessage::HEARTBEAT(data) => {
                        self.handle_heartbeat(data, &header);
                    }
                    MavMessage::LOG_ENTRY(data) => {
                        self.handle_log_entry(data);
                    }
                    MavMessage::LOG_DATA(data) => {
                        self.handle_log_data(data);
                    }
                    MavMessage::PARAM_VALUE(data) => {
                        self.handle_param_value(data, &header, ts, &mut output);
                    }
                    _ => {}
                }

                // --- Decoded message ---
                let fields = extract_decoded_fields(&frame.msg);

                output.decoded_messages.push(DecodedMessage {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    message_key: msg_key,
                    message_name: msg_name.clone(),
                    timestamp_ms: ts,
                    fields,
                    meta: Some(serde_json::json!({
                        "messageId": frame.msg.message_id(),
                        "systemId": header.system_id,
                        "componentId": header.component_id,
                        "packetSequence": header.sequence,
                    })),
                });

                // --- Numeric channels ---
                let channel_prefix = format!("mavlink.{}", msg_name.to_uppercase());
                if let Some(last_msg) = output.decoded_messages.last() {
                    for field in &last_msg.fields {
                        if let DecodedField::Number { key, value, unit } = field {
                            let channel_key = format!("{}.{}", channel_prefix, key);

                            output.channel_samples.push(ChannelSample {
                                session_id: String::new(),
                                peer_id: None,
                                peer_addr: None,
                                timestamp_ms: ts,
                                channel_key: channel_key.clone(),
                                value: *value,
                            });

                            if self.known_channels.insert(channel_key.clone()) {
                                output.new_channels.push(ChannelDescriptor {
                                    session_id: String::new(),
                                    peer_id: None,
                                    peer_addr: None,
                                    channel_key,
                                    display_name: format!("{}.{}", msg_name, key),
                                    unit: unit.clone(),
                                    source_message_name: Some(msg_name.clone()),
                                    source_field_key: Some(key.clone()),
                                    tags: None,
                                });
                            }
                        }
                    }
                }
            }

            self.rx_buf.drain(..consumed);
        }

        // Cap buffer to prevent unbounded growth on bad data.
        if self.rx_buf.len() > 8192 {
            output.logs.push(SessionLogEntry {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                timestamp_ms: now_millis(),
                level: LogLevel::Warn,
                message: format!(
                    "MAVLink parser: discarding {} bytes of unparseable data",
                    self.rx_buf.len()
                ),
            });
            self.rx_buf.clear();
        }

        output
    }

    fn build_tx(&mut self, request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        match request.command_id.as_str() {
            "mavlink.arm" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
                1.0,
            )
            .map(|bytes| vec![bytes]),
            "mavlink.disarm" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
                0.0,
            )
            .map(|bytes| vec![bytes]),
            "mavlink.rtl" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_NAV_RETURN_TO_LAUNCH,
                0.0,
            )
            .map(|bytes| vec![bytes]),
            "mavlink.logs.refresh" => self.handle_refresh(),
            "mavlink.logs.download" => {
                let log_id = request
                    .payload
                    .as_ref()
                    .and_then(|p| p.get("logId"))
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| "Missing or invalid logId".to_string())?;
                self.handle_download(log_id as u32)
            }
            "mavlink.logs.cancel" => self.handle_cancel(),
            "mavlink.params.refresh" => self.handle_param_refresh(),
            _ => Err(format!("Unknown MAVLink command: {}", request.command_id)),
        }
    }

    fn on_idle(&mut self, _timestamp_ms: u64) -> ProtocolOutput {
        self.process_idle()
    }

    fn set_download_root(&mut self, root: PathBuf) {
        self.download_root = Some(root);
    }
}

// ---------------------------------------------------------------------------
// Frame extraction
// ---------------------------------------------------------------------------

/// Try to extract one MAVLink frame from the beginning of `buf`.
fn extract_frame(buf: &[u8]) -> (Option<MavFrame<MavMessage>>, usize) {
    if buf.is_empty() {
        return (None, 0);
    }

    let stx_pos = match buf.iter().position(|&b| b == 0xFE || b == 0xFD) {
        Some(pos) => pos,
        None => return (None, buf.len()),
    };

    let buf = &buf[stx_pos..];
    debug_assert!(!buf.is_empty());

    match buf[0] {
        0xFE => {
            if buf.len() < 2 {
                return (None, stx_pos);
            }
            let payload_len = buf[1] as usize;
            let frame_len = 8 + payload_len;
            if buf.len() < frame_len {
                return (None, stx_pos);
            }
            let deser_input = &buf[2..2 + 4 + payload_len];
            match MavFrame::deser(MavlinkVersion::V1, deser_input) {
                Ok(frame) => (Some(frame), stx_pos + frame_len),
                Err(_) => (None, stx_pos + 1),
            }
        }
        0xFD => {
            if buf.len() < 4 {
                return (None, stx_pos);
            }
            let payload_len = buf[1] as usize;
            let incompat_flags = buf[2];
            let has_signature = (incompat_flags & 0x01) != 0;
            let frame_len = 12 + payload_len + if has_signature { 13 } else { 0 };
            if buf.len() < frame_len {
                return (None, stx_pos);
            }
            let deser_input = &buf[4..4 + 6 + payload_len];
            match MavFrame::deser(MavlinkVersion::V2, deser_input) {
                Ok(frame) => (Some(frame), stx_pos + frame_len),
                Err(_) => (None, stx_pos + 1),
            }
        }
        _ => unreachable!(),
    }
}

// ---------------------------------------------------------------------------
// Field extraction
// ---------------------------------------------------------------------------

fn extract_decoded_fields(msg: &MavMessage) -> Vec<DecodedField> {
    let value = match serde_json::to_value(msg) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    let obj = match value.as_object() {
        Some(o) => o,
        None => return vec![],
    };

    let mut fields = Vec::new();
    for (key, val) in obj {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    fields.push(DecodedField::Number {
                        key: key.clone(),
                        value: f,
                        unit: None,
                    });
                } else if let Some(i) = n.as_i64() {
                    fields.push(DecodedField::Number {
                        key: key.clone(),
                        value: i as f64,
                        unit: None,
                    });
                }
            }
            serde_json::Value::String(s) => {
                fields.push(DecodedField::String {
                    key: key.clone(),
                    value: s.clone(),
                });
            }
            serde_json::Value::Bool(b) => {
                fields.push(DecodedField::Boolean {
                    key: key.clone(),
                    value: *b,
                });
            }
            serde_json::Value::Array(arr) => {
                let values: Vec<serde_json::Value> = arr.to_vec();
                if !values.is_empty() {
                    let all_numbers = values.iter().all(|v| v.is_number());
                    if all_numbers {
                        for (i, v) in values.iter().enumerate() {
                            if let Some(f) = v.as_f64() {
                                fields.push(DecodedField::Number {
                                    key: format!("{}_{}", key, i),
                                    value: f,
                                    unit: None,
                                });
                            }
                        }
                    } else {
                        fields.push(DecodedField::Array {
                            key: key.clone(),
                            value: values,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    fields
}

// ---------------------------------------------------------------------------
// Command building
// ---------------------------------------------------------------------------

fn build_command_long(
    command: mavlink::dialects::ardupilotmega::MavCmd,
    param1: f32,
) -> Result<Vec<u8>, String> {
    use mavlink::dialects::ardupilotmega::{self as dialect, MavMessage};

    let msg = MavMessage::COMMAND_LONG(dialect::COMMAND_LONG_DATA {
        target_system: 1,
        target_component: 1,
        command,
        confirmation: 0,
        param1,
        param2: 0.0,
        param3: 0.0,
        param4: 0.0,
        param5: 0.0,
        param6: 0.0,
        param7: 0.0,
    });

    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(MavHeader::default(), &msg);
    let payload_len = raw.payload_length() as usize;
    let len = 12 + payload_len;
    let bytes = raw.as_slice()[..len].to_vec();
    Ok(bytes)
}

/// Serialize any MAVLink message to V2 wire format.
fn serialize_message(msg: &MavMessage) -> Vec<u8> {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(MavHeader::default(), msg);
    let payload_len = raw.payload_length() as usize;
    let len = 12 + payload_len;
    raw.as_slice()[..len].to_vec()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("uav-gcs-{}-{}", label, now_millis()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn empty_catalog_still_emits_snapshot() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.handle_refresh().unwrap();

        adapter.handle_log_entry(&mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA {
            id: 0,
            num_logs: 0,
            last_log_num: 0,
            time_utc: 0,
            size: 0,
        });

        let output = adapter.process_idle();
        assert!(output.remote_log_catalog_changed);
        assert!(output.remote_log_catalog.is_empty());
        assert_eq!(output.remote_log_progress.len(), 1);
        assert!(matches!(
            output.remote_log_progress[0].state,
            RemoteLogDownloadState::Idle
        ));
    }

    #[test]
    fn cancelled_download_saves_only_contiguous_prefix() {
        let mut adapter = MavlinkAdapter::new();
        let temp_dir = make_temp_dir("cancelled-prefix");

        adapter.download_root = Some(temp_dir.clone());
        adapter.target_system = Some(1);
        adapter.download_log_id = 3;
        adapter.download_expected_size = 64;
        adapter.download_buffer = (0u8..64u8).collect();
        adapter.download_missing = vec![ByteRange { start: 40, end: 64 }];
        adapter.download_received = 40;
        adapter.download_active = true;

        let mut output = ProtocolOutput::new();
        adapter.finalize_download_incomplete(
            &mut output,
            "Cancelled by user",
            RemoteLogDownloadState::Cancelled,
        );

        let progress = adapter.pending_download_progress.as_ref().unwrap();
        assert!(matches!(progress.state, RemoteLogDownloadState::Cancelled));
        let path = progress.local_path.as_ref().unwrap();
        let saved = std::fs::read(path).unwrap();
        assert_eq!(saved.len(), 40);
        assert_eq!(saved, (0u8..40u8).collect::<Vec<_>>());

        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn refresh_is_rejected_while_download_active() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.download_active = true;

        let err = adapter.handle_refresh().unwrap_err();
        assert!(err.contains("download is active"));
    }
}
