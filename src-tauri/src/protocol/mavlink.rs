use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use mavlink::dialects::ardupilotmega::{MavAutopilot, MavMessage, MavParamType};
use mavlink::Message;
use mavlink::{MAVLinkV2MessageRaw, MavFrame, MavHeader, MavlinkVersion};

use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};
use crate::session::types::{
    ByteRange, ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel,
    MavlinkAutopilotVersionEvent, MavlinkParameterValueEvent, RemoteLogDeleteFailure,
    RemoteLogDeleteProgress, RemoteLogDeleteState, RemoteLogDownloadProgress,
    RemoteLogDownloadState, RemoteLogEntry, SessionLogEntry,
};

// ---------------------------------------------------------------------------
// Remote-log timeouts and budgets (per plan §11)
// ---------------------------------------------------------------------------

/// Catalog inactivity timeout (ms) — after last LOG_ENTRY, wait this long.
const CATALOG_TIMEOUT_MS: u64 = 750;
/// Download stall timeout (ms) — if no new data, retry missing ranges.
const DOWNLOAD_STALL_TIMEOUT_MS: u64 = 500;
/// Maximum retry rounds before giving up.
const MAX_RETRY_ROUNDS: u32 = 5;
/// Number of missing ranges requested in one retry round.
const DOWNLOAD_RETRY_RANGES_PER_ROUND: usize = 8;
/// Minimum time between download progress events while data is flowing.
const DOWNLOAD_PROGRESS_EMIT_INTERVAL_MS: u64 = 100;
/// Minimum received-byte delta that forces a download progress event.
const DOWNLOAD_PROGRESS_EMIT_MIN_BYTES: u64 = 32 * 1024;
/// Minimum contiguous prefix required before a partial binary log is worth keeping.
const MIN_PARTIAL_SAVEABLE_PREFIX_BYTES: u64 = 32;
/// MAVLink common message id for AUTOPILOT_VERSION.
const AUTOPILOT_VERSION_MESSAGE_ID: f32 = 148.0;
/// MAVLink FTP RemoveFile request/response constants.
const FTP_HEADER_LEN: usize = 12;
const FTP_OPCODE_REMOVE_FILE: u8 = 8;
const FTP_OPCODE_ACK: u8 = 128;
const FTP_OPCODE_NAK: u8 = 129;
const FTP_DELETE_RESPONSE_TIMEOUT_MS: u64 = 750;
const FTP_DELETE_MAX_RETRIES: u32 = 5;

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

#[derive(Debug, Clone)]
struct RemoteLogDeleteRequest {
    log_id: u32,
    sequence: u16,
    frame: Vec<u8>,
    sent_at_ms: u64,
    retry_count: u32,
}

#[derive(Debug, Clone)]
struct RemoteLogDeleteBatch {
    log_ids: Vec<u32>,
    next_index: usize,
    completed_count: u32,
    current: Option<RemoteLogDeleteRequest>,
    deleted_log_ids: Vec<u32>,
    failures: Vec<RemoteLogDeleteFailure>,
    awaiting_catalog_refresh: bool,
}

pub struct MavlinkAdapter {
    /// Accumulated raw bytes not yet processed into complete frames.
    rx_buf: Vec<u8>,
    /// Set of channel keys already emitted as descriptors.
    known_channels: std::collections::HashSet<String>,

    // -- Remote-log: HEARTBEAT target ----------------------------------------
    /// System id from the most recent HEARTBEAT.
    target_system: Option<u8>,
    /// Component id for the selected autopilot component.
    target_component: Option<u8>,
    /// Autopilot type from the selected HEARTBEAT.
    target_autopilot: Option<MavAutopilot>,
    /// PX4 targets for which AUTOPILOT_VERSION has already been requested.
    autopilot_version_requested_targets: HashSet<(u8, u8)>,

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
    /// Open temp file used as the download target.
    download_file: Option<File>,
    /// Final path for a completed download.
    download_final_path: Option<PathBuf>,
    /// Temporary path written during download.
    download_temp_path: Option<PathBuf>,
    /// Missing byte ranges `[start, end)`.
    download_missing: Vec<ByteRange>,
    /// Total unique bytes received so far.
    download_received: u64,
    /// Timestamp of last unique-byte arrival.
    download_last_progress_ms: u64,
    /// Timestamp of last queued progress event.
    download_last_progress_emit_ms: u64,
    /// Received byte count at last queued progress event.
    download_last_progress_emit_received: u64,
    /// Retry rounds used so far.
    download_retry_count: u32,
    /// Whether the download is active.
    download_active: bool,
    /// Whether to cancel on next idle tick.
    download_cancelled: bool,
    /// Number of LOG_REQUEST_DATA sent so far.
    download_requests_sent: u32,
    /// Deferred I/O error from the RX path.
    download_io_error: Option<String>,

    // -- Remote-log: output buffering ----------------------------------------
    /// Whether a full catalog snapshot needs to be emitted.
    pending_catalog_emit: bool,
    /// Pending download progress event.
    pending_download_progress: Option<RemoteLogDownloadProgress>,
    /// Sequence number for the next MAVLink FTP request.
    ftp_next_sequence: u16,
    /// Active serial FTP log-deletion batch.
    remote_log_delete: Option<RemoteLogDeleteBatch>,
    /// Pending deletion progress event (used when a command starts a batch).
    pending_remote_log_delete_progress: Option<RemoteLogDeleteProgress>,

    // -- Remote-log: save path -----------------------------------------------
    download_root: Option<PathBuf>,
}

impl MavlinkAdapter {
    pub fn new() -> Self {
        Self {
            rx_buf: Vec::with_capacity(4096),
            known_channels: std::collections::HashSet::new(),
            target_system: None,
            target_component: None,
            target_autopilot: None,
            autopilot_version_requested_targets: HashSet::new(),
            catalog_entries: HashMap::new(),
            catalog_start_ms: 0,
            catalog_last_entry_ms: 0,
            catalog_listing: false,
            catalog_has_entries: false,
            catalog_emitted: false,
            download_log_id: 0,
            download_expected_size: 0,
            download_file: None,
            download_final_path: None,
            download_temp_path: None,
            download_missing: Vec::new(),
            download_received: 0,
            download_last_progress_ms: 0,
            download_last_progress_emit_ms: 0,
            download_last_progress_emit_received: 0,
            download_retry_count: 0,
            download_active: false,
            download_cancelled: false,
            download_requests_sent: 0,
            download_io_error: None,
            pending_catalog_emit: false,
            pending_download_progress: None,
            ftp_next_sequence: 0,
            remote_log_delete: None,
            pending_remote_log_delete_progress: None,
            download_root: None,
        }
    }

    // -- Command handlers (called from build_tx) -----------------------------

    fn handle_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        if self.remote_log_delete.is_some() {
            return Err("Cannot refresh catalog while log deletion is active".into());
        }
        self.begin_catalog_refresh()
    }

    fn begin_catalog_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot refresh catalog".to_string())?;
        let target_component = self.target_component();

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
                target_component,
                start: 0,
                end: 0xFFFF,
            });
        Ok(vec![serialize_message(&msg)])
    }

    fn handle_download(&mut self, log_id: u32) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot download".to_string())?;
        let target_component = self.target_component();

        if self.catalog_listing {
            return Err("Catalog refresh is still in progress".into());
        }
        if self.download_active {
            return Err("A download is already active".into());
        }
        if self.remote_log_delete.is_some() {
            return Err("Cannot download while log deletion is active".into());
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
        self.prepare_download_file(log_id, size)?;
        self.download_log_id = log_id;
        self.download_expected_size = size;
        self.download_missing = vec![ByteRange {
            start: 0,
            end: size,
        }];
        self.download_received = 0;
        let now = now_millis();
        self.download_last_progress_ms = now;
        self.download_last_progress_emit_ms = now;
        self.download_last_progress_emit_received = 0;
        self.download_retry_count = 0;
        self.download_active = true;
        self.download_cancelled = false;
        self.download_requests_sent = 1;
        self.download_io_error = None;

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
                target_component,
                id: log_id as u16,
                ofs: 0,
                count: log_request_count(size),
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

    fn handle_delete_logs(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.catalog_listing {
            return Err("Cannot delete logs while catalog refresh is active".into());
        }
        if self.download_active {
            return Err("Cannot delete logs while a download is active".into());
        }
        if self.remote_log_delete.is_some() {
            return Err("A log deletion batch is already active".into());
        }

        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot delete logs".to_string())?;
        let target_component = self.target_component();
        let raw_ids = payload
            .and_then(|value| value.get("logIds"))
            .and_then(serde_json::Value::as_array)
            .ok_or_else(|| "Missing logIds array".to_string())?;
        if raw_ids.is_empty() {
            return Err("Select at least one log to delete".into());
        }
        if raw_ids.len() > 4096 {
            return Err("Too many logs selected for one deletion batch".into());
        }

        let mut seen = HashSet::new();
        let mut log_ids = Vec::with_capacity(raw_ids.len());
        for raw_id in raw_ids {
            let log_id = raw_id
                .as_u64()
                .filter(|id| *id <= u16::MAX as u64)
                .ok_or_else(|| "logIds must contain valid uint16 values".to_string())?
                as u32;
            if !self.catalog_entries.contains_key(&log_id) {
                return Err(format!(
                    "Log {} is not present in the current catalog",
                    log_id
                ));
            }
            if seen.insert(log_id) {
                log_ids.push(log_id);
            }
        }

        let first_log_id = log_ids[0];
        let first = self.build_delete_request(first_log_id, target_system, target_component)?;
        let first_frame = first.frame.clone();
        let batch = RemoteLogDeleteBatch {
            log_ids,
            next_index: 1,
            completed_count: 0,
            current: Some(first),
            deleted_log_ids: Vec::new(),
            failures: Vec::new(),
            awaiting_catalog_refresh: false,
        };
        self.pending_remote_log_delete_progress = Some(build_delete_progress(
            &batch,
            RemoteLogDeleteState::Deleting,
            Some(format!("Deleting log {}", first_log_id)),
        ));
        self.remote_log_delete = Some(batch);

        Ok(vec![first_frame])
    }

    fn build_delete_request(
        &mut self,
        log_id: u32,
        target_system: u8,
        target_component: u8,
    ) -> Result<RemoteLogDeleteRequest, String> {
        let sequence = self.ftp_next_sequence;
        self.ftp_next_sequence = self.ftp_next_sequence.wrapping_add(1);
        let frame = build_ftp_remove_file(target_system, target_component, sequence, log_id)?;
        Ok(RemoteLogDeleteRequest {
            log_id,
            sequence,
            frame,
            sent_at_ms: now_millis(),
            retry_count: 0,
        })
    }

    fn continue_delete_batch(
        &mut self,
        mut batch: RemoteLogDeleteBatch,
        output: &mut ProtocolOutput,
    ) {
        if batch.next_index < batch.log_ids.len() {
            let log_id = batch.log_ids[batch.next_index];
            batch.next_index += 1;
            let target_system = self.target_system.unwrap_or(1);
            let target_component = self.target_component();
            match self.build_delete_request(log_id, target_system, target_component) {
                Ok(request) => {
                    output.pending_tx.push(request.frame.clone());
                    batch.current = Some(request);
                    output
                        .remote_log_delete_progress
                        .push(build_delete_progress(
                            &batch,
                            RemoteLogDeleteState::Deleting,
                            Some(format!("Deleting log {}", log_id)),
                        ));
                    self.remote_log_delete = Some(batch);
                }
                Err(error) => {
                    batch.completed_count += 1;
                    batch.failures.push(RemoteLogDeleteFailure {
                        log_id,
                        error_code: None,
                        message: error,
                    });
                    self.continue_delete_batch(batch, output);
                }
            }
            return;
        }

        batch.current = None;
        batch.awaiting_catalog_refresh = true;
        output
            .remote_log_delete_progress
            .push(build_delete_progress(
                &batch,
                RemoteLogDeleteState::Refreshing,
                Some("Deletion batch finished; refreshing the catalog once".into()),
            ));
        self.remote_log_delete = Some(batch);

        match self.begin_catalog_refresh() {
            Ok(frames) => output.pending_tx.extend(frames),
            Err(error) => self.finish_delete_batch(output, Some(error)),
        }
    }

    fn finish_delete_batch(&mut self, output: &mut ProtocolOutput, forced_error: Option<String>) {
        let Some(batch) = self.remote_log_delete.take() else {
            return;
        };

        let (state, message, level) = if let Some(error) = forced_error {
            (
                RemoteLogDeleteState::Error,
                format!("Deletion finished but catalog refresh failed: {}", error),
                LogLevel::Error,
            )
        } else if batch.failures.is_empty() {
            (
                RemoteLogDeleteState::Complete,
                format!("Deleted {} selected log(s)", batch.deleted_log_ids.len()),
                LogLevel::Info,
            )
        } else if batch.deleted_log_ids.is_empty() {
            (
                RemoteLogDeleteState::Error,
                format!(
                    "Failed to delete all {} selected log(s)",
                    batch.failures.len()
                ),
                LogLevel::Error,
            )
        } else {
            (
                RemoteLogDeleteState::Partial,
                format!(
                    "Deleted {} log(s); {} failed",
                    batch.deleted_log_ids.len(),
                    batch.failures.len()
                ),
                LogLevel::Warn,
            )
        };

        output
            .remote_log_delete_progress
            .push(build_delete_progress(&batch, state, Some(message.clone())));
        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: now_millis(),
            level,
            message,
        });
    }

    fn handle_param_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        let target_system = self
            .target_system
            .ok_or_else(|| "No HEARTBEAT target — cannot request parameters".to_string())?;
        let target_component = self.target_component();

        let mut frames = Vec::with_capacity(2);
        if self.target_autopilot == Some(MavAutopilot::MAV_AUTOPILOT_PX4) {
            // Retry version discovery whenever parameters are explicitly
            // refreshed in case the initial heartbeat-time request was lost.
            frames.push(build_autopilot_version_request(
                target_system,
                target_component,
            ));
        }

        let msg = MavMessage::PARAM_REQUEST_LIST(
            mavlink::dialects::ardupilotmega::PARAM_REQUEST_LIST_DATA {
                target_system,
                target_component,
            },
        );
        frames.push(serialize_message(&msg));
        Ok(frames)
    }

    fn handle_param_set(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        let payload = payload.ok_or_else(|| "Missing parameter write payload".to_string())?;
        let name = payload
            .get("name")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "Missing parameter name".to_string())?;
        if !name.is_ascii() {
            return Err("MAVLink parameter names must be ASCII".into());
        }
        if name.len() > 16 {
            return Err(format!("MAVLink parameter name is too long: {}", name));
        }

        let value = payload
            .get("value")
            .and_then(|value| value.as_f64())
            .filter(|value| value.is_finite())
            .ok_or_else(|| "Missing or invalid parameter value".to_string())?;
        let param_type = payload
            .get("paramType")
            .and_then(|value| value.as_str())
            .ok_or_else(|| "Missing parameter type".to_string())
            .and_then(parse_param_type)?;
        let target_system = payload_u8(payload, "systemId")?
            .or(self.target_system)
            .ok_or_else(|| "No target system for parameter write".to_string())?;
        let target_component =
            payload_u8(payload, "componentId")?.unwrap_or(self.target_component());
        let param_value = encode_param_value(value, param_type)?;

        let msg = MavMessage::PARAM_SET(mavlink::dialects::ardupilotmega::PARAM_SET_DATA {
            target_system,
            target_component,
            param_id: name.into(),
            param_value,
            param_type,
        });
        Ok(vec![serialize_message(&msg)])
    }

    // -- Record handling ----------------------------------------------------

    fn handle_heartbeat(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::HEARTBEAT_DATA,
        header: &MavHeader,
    ) -> Option<Vec<u8>> {
        let is_autopilot = msg.autopilot != MavAutopilot::MAV_AUTOPILOT_INVALID;
        if is_autopilot || self.target_system.is_none() {
            self.target_system = Some(header.system_id);
            self.target_component = Some(header.component_id);
            self.target_autopilot = Some(msg.autopilot);
        }

        let target = (header.system_id, header.component_id);
        if msg.autopilot == MavAutopilot::MAV_AUTOPILOT_PX4
            && self.autopilot_version_requested_targets.insert(target)
        {
            return Some(build_autopilot_version_request(target.0, target.1));
        }

        None
    }

    fn handle_autopilot_version(
        &self,
        msg: &mavlink::dialects::ardupilotmega::AUTOPILOT_VERSION_DATA,
        header: &MavHeader,
        timestamp_ms: u64,
        output: &mut ProtocolOutput,
    ) {
        let is_known_px4_system = self
            .autopilot_version_requested_targets
            .iter()
            .any(|(system_id, _)| *system_id == header.system_id);
        if !is_known_px4_system {
            return;
        }

        let (major, minor, patch, version_type) = decode_flight_sw_version(msg.flight_sw_version);
        output
            .mavlink_autopilot_versions
            .push(MavlinkAutopilotVersionEvent {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                system_id: header.system_id,
                component_id: header.component_id,
                flight_sw_version: msg.flight_sw_version,
                major,
                minor,
                patch,
                version_type,
                vendor_id: msg.vendor_id,
                product_id: msg.product_id,
                timestamp_ms,
            });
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

    fn handle_ftp_response(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) -> bool {
        let Some(mut batch) = self.remote_log_delete.take() else {
            return false;
        };
        if batch.awaiting_catalog_refresh {
            self.remote_log_delete = Some(batch);
            return false;
        }
        let Some(current) = batch.current.as_ref() else {
            self.remote_log_delete = Some(batch);
            return false;
        };

        let payload = &msg.payload;
        let response_sequence = u16::from_le_bytes([payload[0], payload[1]]);
        let opcode = payload[3];
        let size = payload[4] as usize;
        let request_opcode = payload[5];
        let expected_system = self.target_system.unwrap_or(header.system_id);
        let expected_component = self.target_component();
        let source_matches = header.system_id == expected_system
            && (expected_component == 0 || header.component_id == expected_component);
        let response_matches = source_matches
            && request_opcode == FTP_OPCODE_REMOVE_FILE
            && response_sequence == current.sequence.wrapping_add(1)
            && matches!(opcode, FTP_OPCODE_ACK | FTP_OPCODE_NAK);
        if !response_matches {
            self.remote_log_delete = Some(batch);
            return false;
        }

        let current = batch.current.take().expect("delete request checked above");
        let failure = match opcode {
            FTP_OPCODE_ACK if size == 0 => None,
            FTP_OPCODE_ACK => Some(RemoteLogDeleteFailure {
                log_id: current.log_id,
                error_code: None,
                message: format!("Malformed FTP ACK: expected size 0, received {}", size),
            }),
            FTP_OPCODE_NAK if size >= 1 => {
                let error_code = payload[FTP_HEADER_LEN];
                let errno = (size >= 2).then_some(payload[FTP_HEADER_LEN + 1]);
                Some(RemoteLogDeleteFailure {
                    log_id: current.log_id,
                    error_code: Some(error_code),
                    message: ftp_error_message(error_code, errno),
                })
            }
            FTP_OPCODE_NAK => Some(RemoteLogDeleteFailure {
                log_id: current.log_id,
                error_code: None,
                message: "Malformed FTP NAK: missing error code".into(),
            }),
            _ => unreachable!(),
        };

        batch.completed_count += 1;
        if let Some(failure) = failure {
            batch.failures.push(failure);
        } else {
            batch.deleted_log_ids.push(current.log_id);
        }
        self.continue_delete_batch(batch, output);
        true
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
            value: decode_param_value(msg.param_value, msg.param_type),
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

        let src_data = &msg.data[..write_len];
        if let Some(file) = self.download_file.as_mut() {
            if let Err(err) = file
                .seek(SeekFrom::Start(ofs))
                .and_then(|_| file.write_all(src_data))
            {
                self.download_io_error = Some(format!("Failed to write log data: {}", err));
                return;
            }
        } else {
            self.download_io_error = Some("Download file is not open".into());
            return;
        }

        // Update received count and missing ranges.
        let prev_received = self.download_received;
        self.update_missing_ranges(ofs, write_end);
        self.update_received_bytes();

        if self.download_received > prev_received {
            self.download_last_progress_ms = now_millis();
            self.download_retry_count = 0;
            self.maybe_queue_download_progress(RemoteLogDownloadState::Downloading);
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

    fn queue_download_progress(&mut self, state: RemoteLogDownloadState) {
        let now = now_millis();
        self.download_last_progress_emit_ms = now;
        self.download_last_progress_emit_received = self.download_received;
        self.pending_download_progress = Some(self.build_progress(state));
    }

    fn maybe_queue_download_progress(&mut self, state: RemoteLogDownloadState) {
        let now = now_millis();
        let time_due = now.saturating_sub(self.download_last_progress_emit_ms)
            >= DOWNLOAD_PROGRESS_EMIT_INTERVAL_MS;
        let byte_due = self
            .download_received
            .saturating_sub(self.download_last_progress_emit_received)
            >= DOWNLOAD_PROGRESS_EMIT_MIN_BYTES;

        if time_due || byte_due {
            self.queue_download_progress(state);
        }
    }

    // -- Idle-time processing ------------------------------------------------

    fn process_delete_timeout(&mut self, output: &mut ProtocolOutput) {
        let Some(mut batch) = self.remote_log_delete.take() else {
            return;
        };
        if batch.awaiting_catalog_refresh {
            self.remote_log_delete = Some(batch);
            return;
        }
        let Some(current) = batch.current.as_mut() else {
            self.remote_log_delete = Some(batch);
            return;
        };
        if now_millis().saturating_sub(current.sent_at_ms) < FTP_DELETE_RESPONSE_TIMEOUT_MS {
            self.remote_log_delete = Some(batch);
            return;
        }

        if current.retry_count < FTP_DELETE_MAX_RETRIES {
            current.retry_count += 1;
            current.sent_at_ms = now_millis();
            let retry_frame = current.frame.clone();
            let retry_log_id = current.log_id;
            let retry_count = current.retry_count;
            output.pending_tx.push(retry_frame);
            output
                .remote_log_delete_progress
                .push(build_delete_progress(
                    &batch,
                    RemoteLogDeleteState::Deleting,
                    Some(format!(
                        "Retrying log {} ({}/{})",
                        retry_log_id, retry_count, FTP_DELETE_MAX_RETRIES
                    )),
                ));
            self.remote_log_delete = Some(batch);
            return;
        }

        let current = batch.current.take().expect("delete request checked above");
        batch.completed_count += 1;
        batch.failures.push(RemoteLogDeleteFailure {
            log_id: current.log_id,
            error_code: None,
            message: format!(
                "FTP RemoveFile timed out after {} retries",
                FTP_DELETE_MAX_RETRIES
            ),
        });
        self.continue_delete_batch(batch, output);
    }

    fn process_idle(&mut self) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();

        if let Some(progress) = self.pending_remote_log_delete_progress.take() {
            output.remote_log_delete_progress.push(progress);
        }

        self.process_delete_timeout(&mut output);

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
                if self
                    .remote_log_delete
                    .as_ref()
                    .is_some_and(|batch| batch.awaiting_catalog_refresh)
                {
                    self.finish_delete_batch(&mut output, Some("Catalog refresh timed out".into()));
                }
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
                    file_name: self.remote_log_file_name(e.log_id),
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
            if self
                .remote_log_delete
                .as_ref()
                .is_some_and(|batch| batch.awaiting_catalog_refresh)
            {
                self.finish_delete_batch(&mut output, None);
            }
        }

        if self.download_active {
            if let Some(error) = self.download_io_error.take() {
                self.finalize_download_error(&mut output, error);
            }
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

                    let retry_ranges = self
                        .download_missing
                        .iter()
                        .take(DOWNLOAD_RETRY_RANGES_PER_ROUND)
                        .cloned()
                        .collect::<Vec<_>>();

                    if !retry_ranges.is_empty() {
                        let target_system = self.target_system.unwrap_or(1);
                        let target_component = self.target_component();
                        let first_range = retry_ranges.first().cloned();
                        let last_range = retry_ranges.last().cloned();

                        for range in &retry_ranges {
                            let msg = MavMessage::LOG_REQUEST_DATA(
                                mavlink::dialects::ardupilotmega::LOG_REQUEST_DATA_DATA {
                                    target_system,
                                    target_component,
                                    id: self.download_log_id as u16,
                                    ofs: range.start as u32,
                                    count: log_request_count(range.end - range.start),
                                },
                            );
                            self.download_requests_sent += 1;
                            output.pending_tx.push(serialize_message(&msg));
                        }

                        if let (Some(first), Some(last)) = (first_range, last_range) {
                            output.logs.push(SessionLogEntry {
                                session_id: String::new(),
                                peer_id: None,
                                peer_addr: None,
                                timestamp_ms: now_millis(),
                                level: LogLevel::Info,
                                message: format!(
                                    "Retry {}/{}: requesting {} missing range(s), first {}-{}, last {}-{}",
                                    self.download_retry_count,
                                    MAX_RETRY_ROUNDS,
                                    retry_ranges.len(),
                                    first.start,
                                    first.end,
                                    last.start,
                                    last.end
                                ),
                            });
                        }

                        self.queue_download_progress(RemoteLogDownloadState::Retrying);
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

        match self.finalize_download_file(None) {
            Ok(local_path) => {
                let message = format!("Saved to {}", local_path);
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

    fn finalize_download_error(&mut self, output: &mut ProtocolOutput, error: String) {
        let log_id = self.download_log_id;
        self.queue_request_end(output);
        self.discard_temp_download();

        self.pending_download_progress = Some(RemoteLogDownloadProgress {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id,
            state: RemoteLogDownloadState::Error,
            expected_size_bytes: self.download_expected_size,
            received_size_bytes: self.download_received,
            missing_ranges: self.download_missing.clone(),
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

    fn contiguous_prefix_len(&self) -> u64 {
        let mut sorted = self.download_missing.clone();
        sorted.sort_by_key(|range| range.start);
        if let Some(first_missing) = sorted.first() {
            return first_missing.start;
        }
        self.download_expected_size
    }

    fn queue_request_end(&self, output: &mut ProtocolOutput) {
        if let Some(sysid) = self.target_system {
            let end_msg = MavMessage::LOG_REQUEST_END(
                mavlink::dialects::ardupilotmega::LOG_REQUEST_END_DATA {
                    target_system: sysid,
                    target_component: self.target_component(),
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
        self.discard_temp_download();
        self.download_missing.clear();
        self.download_received = 0;
        self.download_last_progress_ms = 0;
        self.download_last_progress_emit_ms = 0;
        self.download_last_progress_emit_received = 0;
        self.download_retry_count = 0;
        self.download_requests_sent = 0;
        self.download_io_error = None;
    }

    // -- Remote-log file handling -------------------------------------------

    fn target_component(&self) -> u8 {
        self.target_component.unwrap_or(0)
    }

    fn remote_log_extension(&self) -> &'static str {
        match self.target_autopilot {
            Some(MavAutopilot::MAV_AUTOPILOT_PX4) => "ulg",
            Some(MavAutopilot::MAV_AUTOPILOT_ARDUPILOTMEGA) => "bin",
            _ => "log",
        }
    }

    fn remote_log_file_name(&self, log_id: u32) -> String {
        format!("LOG{:05}.{}", log_id, self.remote_log_extension())
    }

    fn remote_log_directory(&self) -> &'static str {
        remote_log_directory_for_extension(self.remote_log_extension())
    }

    fn prepare_download_file(&mut self, log_id: u32, size: u64) -> Result<(), String> {
        let root = self
            .download_root
            .as_ref()
            .ok_or_else(|| "Download directory is not configured".to_string())?;
        let root = root.join(self.remote_log_directory());

        std::fs::create_dir_all(&root)
            .map_err(|e| format!("Failed to create download dir {:?}: {}", root, e))?;

        let final_path = unique_remote_log_path(&root, log_id, self.remote_log_extension());
        let temp_path = final_path.with_extension(format!(
            "{}.download",
            final_path
                .extension()
                .and_then(|ext| ext.to_str())
                .unwrap_or("log")
        ));

        let file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("Failed to create temp download {:?}: {}", temp_path, e))?;
        file.set_len(size)
            .map_err(|e| format!("Failed to allocate temp download {:?}: {}", temp_path, e))?;

        self.download_file = Some(file);
        self.download_final_path = Some(final_path);
        self.download_temp_path = Some(temp_path);

        Ok(())
    }

    fn finalize_download_file(&mut self, partial_len: Option<u64>) -> Result<String, String> {
        if let Some(mut file) = self.download_file.take() {
            if let Some(len) = partial_len {
                file.set_len(len)
                    .map_err(|e| format!("Failed to truncate partial download: {}", e))?;
            }
            file.flush()
                .map_err(|e| format!("Failed to flush download file: {}", e))?;
            file.sync_all()
                .map_err(|e| format!("Failed to sync download file: {}", e))?;
        }

        let temp_path = self
            .download_temp_path
            .clone()
            .ok_or_else(|| "Download temp path is missing".to_string())?;
        let configured_final_path = self
            .download_final_path
            .take()
            .ok_or_else(|| "Download final path is missing".to_string())?;
        let resolved_final_path = match detect_remote_log_extension(&temp_path) {
            Some(extension)
                if configured_final_path
                    .extension()
                    .and_then(|value| value.to_str())
                    != Some(extension) =>
            {
                let root = self
                    .download_root
                    .as_ref()
                    .ok_or_else(|| "Download directory is not configured".to_string())?
                    .join(remote_log_directory_for_extension(extension));
                std::fs::create_dir_all(&root)
                    .map_err(|e| format!("Failed to create download dir {:?}: {}", root, e))?;
                unique_remote_log_path(&root, self.download_log_id, extension)
            }
            _ => configured_final_path,
        };
        let final_path = match partial_len {
            Some(_) => partial_remote_log_path(&resolved_final_path),
            None => resolved_final_path,
        };

        std::fs::rename(&temp_path, &final_path)
            .map_err(|e| format!("Failed to move download to {:?}: {}", final_path, e))?;
        self.download_temp_path = None;
        self.download_final_path = None;

        Ok(final_path.to_string_lossy().to_string())
    }

    fn discard_temp_download(&mut self) {
        self.download_file = None;
        if let Some(temp_path) = self.download_temp_path.take() {
            let _ = std::fs::remove_file(temp_path);
        }
        self.download_final_path = None;
    }
}

fn remote_log_directory_for_extension(extension: &str) -> &'static str {
    if extension == "ulg" {
        "ulg"
    } else {
        "hlog"
    }
}

fn detect_remote_log_extension(path: &std::path::Path) -> Option<&'static str> {
    let mut file = File::open(path).ok()?;
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).ok()?;
    match &magic {
        b"HLOG" => Some("hlog"),
        b"ULog" => Some("ulg"),
        _ => None,
    }
}

fn unique_remote_log_path(root: &std::path::Path, log_id: u32, extension: &str) -> PathBuf {
    for suffix in 0.. {
        let stem = if suffix == 0 {
            format!("LOG{:05}", log_id)
        } else {
            format!("LOG{:05}_{}", log_id, suffix)
        };
        let candidate = root.join(format!("{}.{}", stem, extension));
        let temp_candidate = candidate.with_extension(format!("{}.download", extension));
        if !candidate.exists() && !temp_candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn partial_remote_log_path(final_path: &std::path::Path) -> PathBuf {
    let parent = final_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new(""));
    let stem = final_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("LOG");
    let extension = final_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("log");

    for suffix in 0.. {
        let candidate_stem = if suffix == 0 {
            format!("{}.partial", stem)
        } else {
            format!("{}.partial_{}", stem, suffix)
        };
        let candidate = parent.join(format!("{}.{}", candidate_stem, extension));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

fn log_request_count(byte_count: u64) -> u32 {
    byte_count.min(u32::MAX as u64) as u32
}

fn payload_u8(payload: &serde_json::Value, key: &str) -> Result<Option<u8>, String> {
    let Some(value) = payload.get(key) else {
        return Ok(None);
    };
    let raw = value
        .as_u64()
        .ok_or_else(|| format!("Invalid {}: expected integer", key))?;
    if raw > u8::MAX as u64 {
        return Err(format!("Invalid {}: {}", key, raw));
    }
    Ok(Some(raw as u8))
}

fn parse_param_type(value: &str) -> Result<MavParamType, String> {
    let normalized = value.trim();
    match normalized {
        "MAV_PARAM_TYPE_UINT8" | "UINT8" => Ok(MavParamType::MAV_PARAM_TYPE_UINT8),
        "MAV_PARAM_TYPE_INT8" | "INT8" => Ok(MavParamType::MAV_PARAM_TYPE_INT8),
        "MAV_PARAM_TYPE_UINT16" | "UINT16" => Ok(MavParamType::MAV_PARAM_TYPE_UINT16),
        "MAV_PARAM_TYPE_INT16" | "INT16" => Ok(MavParamType::MAV_PARAM_TYPE_INT16),
        "MAV_PARAM_TYPE_UINT32" | "UINT32" => Ok(MavParamType::MAV_PARAM_TYPE_UINT32),
        "MAV_PARAM_TYPE_INT32" | "INT32" => Ok(MavParamType::MAV_PARAM_TYPE_INT32),
        "MAV_PARAM_TYPE_UINT64" | "UINT64" => Ok(MavParamType::MAV_PARAM_TYPE_UINT64),
        "MAV_PARAM_TYPE_INT64" | "INT64" => Ok(MavParamType::MAV_PARAM_TYPE_INT64),
        "MAV_PARAM_TYPE_REAL32" | "REAL32" => Ok(MavParamType::MAV_PARAM_TYPE_REAL32),
        "MAV_PARAM_TYPE_REAL64" | "REAL64" => Ok(MavParamType::MAV_PARAM_TYPE_REAL64),
        _ => Err(format!("Unsupported MAVLink parameter type: {}", value)),
    }
}

fn decode_param_value(encoded: f32, param_type: MavParamType) -> f64 {
    let bytes = encoded.to_le_bytes();
    match param_type {
        MavParamType::MAV_PARAM_TYPE_UINT8 => bytes[0] as f64,
        MavParamType::MAV_PARAM_TYPE_INT8 => i8::from_le_bytes([bytes[0]]) as f64,
        MavParamType::MAV_PARAM_TYPE_UINT16 => u16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        MavParamType::MAV_PARAM_TYPE_INT16 => i16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        MavParamType::MAV_PARAM_TYPE_UINT32 => {
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        MavParamType::MAV_PARAM_TYPE_INT32 => {
            i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        MavParamType::MAV_PARAM_TYPE_REAL32 => encoded as f64,
        MavParamType::MAV_PARAM_TYPE_UINT64
        | MavParamType::MAV_PARAM_TYPE_INT64
        | MavParamType::MAV_PARAM_TYPE_REAL64 => encoded as f64,
    }
}

fn encode_param_value(value: f64, param_type: MavParamType) -> Result<f32, String> {
    match param_type {
        MavParamType::MAV_PARAM_TYPE_UINT8 => encode_integer_param(value, 0.0, u8::MAX as f64)
            .map(|value| f32::from_le_bytes([value as u8, 0, 0, 0])),
        MavParamType::MAV_PARAM_TYPE_INT8 => {
            encode_integer_param(value, i8::MIN as f64, i8::MAX as f64).map(|value| {
                let bytes = (value as i8).to_le_bytes();
                f32::from_le_bytes([bytes[0], 0, 0, 0])
            })
        }
        MavParamType::MAV_PARAM_TYPE_UINT16 => encode_integer_param(value, 0.0, u16::MAX as f64)
            .map(|value| {
                let bytes = (value as u16).to_le_bytes();
                f32::from_le_bytes([bytes[0], bytes[1], 0, 0])
            }),
        MavParamType::MAV_PARAM_TYPE_INT16 => {
            encode_integer_param(value, i16::MIN as f64, i16::MAX as f64).map(|value| {
                let bytes = (value as i16).to_le_bytes();
                f32::from_le_bytes([bytes[0], bytes[1], 0, 0])
            })
        }
        MavParamType::MAV_PARAM_TYPE_UINT32 => encode_integer_param(value, 0.0, u32::MAX as f64)
            .map(|value| f32::from_le_bytes((value as u32).to_le_bytes())),
        MavParamType::MAV_PARAM_TYPE_INT32 => {
            encode_integer_param(value, i32::MIN as f64, i32::MAX as f64)
                .map(|value| f32::from_le_bytes((value as i32).to_le_bytes()))
        }
        MavParamType::MAV_PARAM_TYPE_REAL32 => {
            if value < f32::MIN as f64 || value > f32::MAX as f64 {
                Err(format!(
                    "Parameter value is outside REAL32 range: {}",
                    value
                ))
            } else {
                Ok(value as f32)
            }
        }
        MavParamType::MAV_PARAM_TYPE_UINT64
        | MavParamType::MAV_PARAM_TYPE_INT64
        | MavParamType::MAV_PARAM_TYPE_REAL64 => Err(format!(
            "MAVLink parameter type {:?} cannot be encoded into PARAM_SET",
            param_type
        )),
    }
}

fn encode_integer_param(value: f64, min: f64, max: f64) -> Result<f64, String> {
    if (value - value.round()).abs() > 1e-9 {
        return Err(format!(
            "Integer parameter requires an integer value: {}",
            value
        ));
    }
    if value < min || value > max {
        return Err(format!(
            "Integer parameter value {} is outside range {}..{}",
            value, min, max
        ));
    }
    Ok(value.round())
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
                let mut suppress_decoded = false;

                // -- Remote-log message handling -------------------------
                match &frame.msg {
                    MavMessage::HEARTBEAT(data) => {
                        if let Some(request) = self.handle_heartbeat(data, &header) {
                            output.pending_tx.push(request);
                        }
                    }
                    MavMessage::AUTOPILOT_VERSION(data) => {
                        self.handle_autopilot_version(data, &header, ts, &mut output);
                    }
                    MavMessage::LOG_ENTRY(data) => {
                        self.handle_log_entry(data);
                    }
                    MavMessage::LOG_DATA(data) => {
                        self.handle_log_data(data);
                    }
                    MavMessage::FILE_TRANSFER_PROTOCOL(data) => {
                        suppress_decoded = self.handle_ftp_response(data, &header, &mut output);
                    }
                    MavMessage::PARAM_VALUE(data) => {
                        self.handle_param_value(data, &header, ts, &mut output);
                    }
                    _ => {}
                }

                let is_download_payload =
                    matches!(&frame.msg, MavMessage::LOG_DATA(_)) && self.download_active;
                if is_download_payload || suppress_decoded {
                    self.rx_buf.drain(..consumed);
                    continue;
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
            "mavlink.logs.delete" => self.handle_delete_logs(request.payload.as_ref()),
            "mavlink.params.refresh" => self.handle_param_refresh(),
            "mavlink.params.set" => self.handle_param_set(request.payload.as_ref()),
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

fn build_autopilot_version_request(target_system: u8, target_component: u8) -> Vec<u8> {
    use mavlink::dialects::ardupilotmega::{self as dialect, MavCmd, MavMessage};

    let msg = MavMessage::COMMAND_LONG(dialect::COMMAND_LONG_DATA {
        target_system,
        target_component,
        command: MavCmd::MAV_CMD_REQUEST_MESSAGE,
        confirmation: 0,
        param1: AUTOPILOT_VERSION_MESSAGE_ID,
        param2: 0.0,
        param3: 0.0,
        param4: 0.0,
        param5: 0.0,
        param6: 0.0,
        param7: 0.0,
    });
    serialize_message(&msg)
}

fn build_ftp_remove_file(
    target_system: u8,
    target_component: u8,
    sequence: u16,
    log_id: u32,
) -> Result<Vec<u8>, String> {
    let path = format!("LOGS/LOG{:05}.hlog", log_id);
    let path_bytes = path.as_bytes();
    if path_bytes.len() > 251 - FTP_HEADER_LEN {
        return Err("FTP RemoveFile path is too long".into());
    }

    let mut payload = [0_u8; 251];
    payload[0..2].copy_from_slice(&sequence.to_le_bytes());
    payload[2] = 0; // session
    payload[3] = FTP_OPCODE_REMOVE_FILE;
    payload[4] = path_bytes.len() as u8;
    payload[5] = 0; // req_opcode
    payload[6] = 0; // burst_complete
    payload[7] = 0; // padding
    payload[8..12].copy_from_slice(&0_u32.to_le_bytes());
    payload[FTP_HEADER_LEN..FTP_HEADER_LEN + path_bytes.len()].copy_from_slice(path_bytes);

    let msg = MavMessage::FILE_TRANSFER_PROTOCOL(
        mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
            target_network: 0,
            target_system,
            target_component,
            payload,
        },
    );
    Ok(serialize_message(&msg))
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

fn build_delete_progress(
    batch: &RemoteLogDeleteBatch,
    state: RemoteLogDeleteState,
    message: Option<String>,
) -> RemoteLogDeleteProgress {
    RemoteLogDeleteProgress {
        session_id: String::new(),
        peer_id: None,
        peer_addr: None,
        state,
        total_count: batch.log_ids.len() as u32,
        completed_count: batch.completed_count,
        current_log_id: batch.current.as_ref().map(|request| request.log_id),
        deleted_log_ids: batch.deleted_log_ids.clone(),
        failures: batch.failures.clone(),
        message,
    }
}

fn ftp_error_message(error_code: u8, errno: Option<u8>) -> String {
    let description = match error_code {
        0 => "No error",
        1 => "Operation failed",
        2 => "Operation failed with errno",
        3 => "Invalid data size",
        4 => "Invalid session",
        5 => "No sessions available",
        6 => "End of file",
        7 => "Unknown command",
        8 => "File already exists",
        9 => "File is protected",
        10 => "File not found",
        _ => "Unknown FTP error",
    };
    match errno {
        Some(errno) => format!(
            "{} (FTP error {}, errno {})",
            description, error_code, errno
        ),
        None => format!("{} (FTP error {})", description, error_code),
    }
}

fn decode_flight_sw_version(encoded: u32) -> (u8, u8, u8, u8) {
    (
        ((encoded >> 24) & 0xff) as u8,
        ((encoded >> 16) & 0xff) as u8,
        ((encoded >> 8) & 0xff) as u8,
        (encoded & 0xff) as u8,
    )
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn insert_catalog_entry(adapter: &mut MavlinkAdapter, log_id: u32, total: u32) {
        adapter.catalog_entries.insert(
            log_id,
            CollectedLogEntry {
                log_id,
                size_bytes: 1024,
                num_logs: total,
                last_log_num: log_id,
            },
        );
    }

    fn ftp_response(
        request_sequence: u16,
        opcode: u8,
        error: Option<u8>,
    ) -> mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
        let mut payload = [0_u8; 251];
        payload[0..2].copy_from_slice(&request_sequence.wrapping_add(1).to_le_bytes());
        payload[3] = opcode;
        payload[4] = u8::from(error.is_some());
        payload[5] = FTP_OPCODE_REMOVE_FILE;
        if let Some(error) = error {
            payload[FTP_HEADER_LEN] = error;
        }
        mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
            target_network: 0,
            target_system: 255,
            target_component: 0,
            payload,
        }
    }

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
    fn ftp_remove_file_frame_matches_flight_controller_contract() {
        let bytes = build_ftp_remove_file(1, 2, 0x1234, 42).unwrap();
        let (frame, consumed) = extract_frame(&bytes);
        assert_eq!(consumed, bytes.len());
        let frame = frame.expect("valid MAVLink FTP frame");
        let MavMessage::FILE_TRANSFER_PROTOCOL(message) = frame.msg else {
            panic!("expected FILE_TRANSFER_PROTOCOL");
        };

        assert_eq!(message.target_system, 1);
        assert_eq!(message.target_component, 2);
        assert_eq!(
            u16::from_le_bytes([message.payload[0], message.payload[1]]),
            0x1234
        );
        assert_eq!(message.payload[2], 0);
        assert_eq!(message.payload[3], FTP_OPCODE_REMOVE_FILE);
        assert_eq!(message.payload[5], 0);
        assert_eq!(&message.payload[8..12], &[0, 0, 0, 0]);
        let path_len = message.payload[4] as usize;
        assert_eq!(
            &message.payload[FTP_HEADER_LEN..FTP_HEADER_LEN + path_len],
            b"LOGS/LOG00042.hlog"
        );
    }

    #[test]
    fn delete_batch_is_serial_and_refreshes_catalog_once_at_the_end() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.target_component = Some(2);
        insert_catalog_entry(&mut adapter, 7, 2);
        insert_catalog_entry(&mut adapter, 8, 2);

        let initial_frames = adapter
            .handle_delete_logs(Some(&serde_json::json!({ "logIds": [7, 8] })))
            .unwrap();
        assert_eq!(initial_frames.len(), 1);
        let first_sequence = adapter
            .remote_log_delete
            .as_ref()
            .and_then(|batch| batch.current.as_ref())
            .unwrap()
            .sequence;

        let mut first_output = ProtocolOutput::new();
        assert!(adapter.handle_ftp_response(
            &ftp_response(first_sequence, FTP_OPCODE_ACK, None),
            &MavHeader {
                system_id: 1,
                component_id: 2,
                sequence: 0,
            },
            &mut first_output,
        ));
        assert_eq!(first_output.pending_tx.len(), 1);
        assert!(!adapter.catalog_listing);
        let second_sequence = adapter
            .remote_log_delete
            .as_ref()
            .and_then(|batch| batch.current.as_ref())
            .unwrap()
            .sequence;

        let mut second_output = ProtocolOutput::new();
        assert!(adapter.handle_ftp_response(
            &ftp_response(second_sequence, FTP_OPCODE_ACK, None),
            &MavHeader {
                system_id: 1,
                component_id: 2,
                sequence: 0,
            },
            &mut second_output,
        ));
        assert_eq!(second_output.pending_tx.len(), 1);
        assert!(adapter.catalog_listing);
        let (refresh_frame, _) = extract_frame(&second_output.pending_tx[0]);
        assert!(matches!(
            refresh_frame.map(|frame| frame.msg),
            Some(MavMessage::LOG_REQUEST_LIST(_))
        ));

        adapter.handle_log_entry(&mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA {
            id: 0,
            num_logs: 0,
            last_log_num: 0,
            time_utc: 0,
            size: 0,
        });
        let completed = adapter.process_idle();
        assert!(completed.remote_log_catalog_changed);
        assert!(completed.remote_log_catalog.is_empty());
        assert!(completed.remote_log_delete_progress.iter().any(|progress| {
            matches!(progress.state, RemoteLogDeleteState::Complete)
                && progress.deleted_log_ids == vec![7, 8]
        }));
        assert!(adapter.remote_log_delete.is_none());
    }

    #[test]
    fn delete_nak_is_recorded_without_aborting_batch_cleanup() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.target_component = Some(2);
        insert_catalog_entry(&mut adapter, 9, 1);
        adapter
            .handle_delete_logs(Some(&serde_json::json!({ "logIds": [9] })))
            .unwrap();
        let sequence = adapter
            .remote_log_delete
            .as_ref()
            .unwrap()
            .current
            .as_ref()
            .unwrap()
            .sequence;

        let mut output = ProtocolOutput::new();
        adapter.handle_ftp_response(
            &ftp_response(sequence, FTP_OPCODE_NAK, Some(10)),
            &MavHeader {
                system_id: 1,
                component_id: 2,
                sequence: 0,
            },
            &mut output,
        );

        let batch = adapter.remote_log_delete.as_ref().unwrap();
        assert!(batch.awaiting_catalog_refresh);
        assert_eq!(batch.failures.len(), 1);
        assert_eq!(batch.failures[0].error_code, Some(10));
        assert_eq!(output.pending_tx.len(), 1);
    }

    #[test]
    fn delete_timeout_retry_reuses_identical_frame_and_sequence() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        insert_catalog_entry(&mut adapter, 11, 1);
        let initial = adapter
            .handle_delete_logs(Some(&serde_json::json!({ "logIds": [11] })))
            .unwrap()
            .remove(0);
        let batch = adapter.remote_log_delete.as_mut().unwrap();
        batch.current.as_mut().unwrap().sent_at_ms =
            now_millis().saturating_sub(FTP_DELETE_RESPONSE_TIMEOUT_MS + 1);
        let sequence = batch.current.as_ref().unwrap().sequence;

        let retry = adapter.process_idle();
        assert_eq!(retry.pending_tx, vec![initial]);
        let current = adapter
            .remote_log_delete
            .as_ref()
            .unwrap()
            .current
            .as_ref()
            .unwrap();
        assert_eq!(current.sequence, sequence);
        assert_eq!(current.retry_count, 1);
    }

    #[test]
    fn cancelled_download_saves_only_contiguous_prefix() {
        let mut adapter = MavlinkAdapter::new();
        let temp_dir = make_temp_dir("cancelled-prefix");

        adapter.download_root = Some(temp_dir.clone());
        adapter.target_system = Some(1);
        adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
        adapter.download_log_id = 3;
        adapter.download_expected_size = 64;
        adapter.download_final_path = Some(temp_dir.join("LOG00003.ulg"));
        adapter.download_temp_path = Some(temp_dir.join("LOG00003.ulg.download"));
        let mut file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(adapter.download_temp_path.as_ref().unwrap())
            .unwrap();
        std::io::Write::write_all(&mut file, &(0u8..64u8).collect::<Vec<_>>()).unwrap();
        adapter.download_file = Some(file);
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
        assert!(path.ends_with("LOG00003.partial.ulg"));
        let saved = std::fs::read(path).unwrap();
        assert_eq!(saved.len(), 40);
        assert_eq!(saved, (0u8..40u8).collect::<Vec<_>>());

        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn px4_catalog_uses_ulg_extension() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
        adapter.catalog_entries.insert(
            7,
            CollectedLogEntry {
                log_id: 7,
                size_bytes: 1024,
                num_logs: 1,
                last_log_num: 7,
            },
        );
        adapter.pending_catalog_emit = true;

        let output = adapter.process_idle();
        assert_eq!(output.remote_log_catalog[0].file_name, "LOG00007.ulg");
    }

    #[test]
    fn px4_downloads_are_saved_in_shared_ulg_directory() {
        let mut adapter = MavlinkAdapter::new();
        let temp_dir = make_temp_dir("px4-ulg-directory");
        adapter.download_root = Some(temp_dir.clone());
        adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);

        adapter.prepare_download_file(4, 16).unwrap();

        assert_eq!(
            adapter.download_final_path.as_deref(),
            Some(temp_dir.join("ulg").join("LOG00004.ulg").as_path())
        );
        assert!(temp_dir.join("ulg").join("LOG00004.ulg.download").exists());

        adapter.discard_temp_download();
        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn downloaded_hlog_magic_overrides_generic_log_extension() {
        let mut adapter = MavlinkAdapter::new();
        let temp_dir = make_temp_dir("detected-hlog-extension");
        adapter.download_root = Some(temp_dir.clone());
        adapter.download_log_id = 9;
        adapter.prepare_download_file(9, 32).unwrap();

        let file = adapter.download_file.as_mut().unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();
        file.write_all(b"HLOG").unwrap();

        let saved_path = adapter.finalize_download_file(None).unwrap();

        assert!(saved_path.ends_with("hlog/LOG00009.hlog"));
        assert!(std::path::Path::new(&saved_path).exists());
        assert!(!temp_dir.join("hlog").join("LOG00009.log").exists());

        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn remote_log_magic_detects_supported_openable_formats() {
        let temp_dir = make_temp_dir("remote-log-magic");
        let hlog_path = temp_dir.join("sample-a");
        let ulg_path = temp_dir.join("sample-b");
        let unknown_path = temp_dir.join("sample-c");
        std::fs::write(&hlog_path, b"HLOG payload").unwrap();
        std::fs::write(&ulg_path, b"ULog payload").unwrap();
        std::fs::write(&unknown_path, b"data payload").unwrap();

        assert_eq!(detect_remote_log_extension(&hlog_path), Some("hlog"));
        assert_eq!(detect_remote_log_extension(&ulg_path), Some("ulg"));
        assert_eq!(detect_remote_log_extension(&unknown_path), None);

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

    #[test]
    fn active_download_log_data_is_not_emitted_as_decoded_message() {
        let mut adapter = MavlinkAdapter::new();
        let temp_dir = make_temp_dir("log-data-suppression");
        let temp_path = temp_dir.join("LOG00001.ulg.download");
        let file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&temp_path)
            .unwrap();
        file.set_len(90).unwrap();

        adapter.download_file = Some(file);
        adapter.download_temp_path = Some(temp_path);
        adapter.download_log_id = 1;
        adapter.download_expected_size = 90;
        adapter.download_missing = vec![ByteRange { start: 0, end: 90 }];
        adapter.download_active = true;

        let msg = MavMessage::LOG_DATA(mavlink::dialects::ardupilotmega::LOG_DATA_DATA {
            id: 1,
            ofs: 0,
            count: 90,
            data: [42; 90],
        });
        let output = adapter.on_rx(&serialize_message(&msg), 0);

        assert!(output.decoded_messages.is_empty());
        assert!(output.channel_samples.is_empty());
        assert_eq!(adapter.download_received, 90);

        std::fs::remove_dir_all(temp_dir).unwrap();
    }

    #[test]
    fn retry_requests_multiple_missing_ranges_per_round() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.download_active = true;
        adapter.download_log_id = 2;
        adapter.download_expected_size = 1_000;
        adapter.download_missing = (0..10)
            .map(|index| ByteRange {
                start: index * 100,
                end: index * 100 + 50,
            })
            .collect();
        adapter.download_last_progress_ms =
            now_millis().saturating_sub(DOWNLOAD_STALL_TIMEOUT_MS + 1);

        let output = adapter.process_idle();

        assert_eq!(output.pending_tx.len(), DOWNLOAD_RETRY_RANGES_PER_ROUND);
        assert_eq!(
            adapter.download_requests_sent,
            DOWNLOAD_RETRY_RANGES_PER_ROUND as u32
        );
        assert_eq!(adapter.download_retry_count, 1);
        assert_eq!(output.remote_log_progress.len(), 1);
        assert!(matches!(
            output.remote_log_progress[0].state,
            RemoteLogDownloadState::Retrying
        ));
    }

    #[test]
    fn int32_param_value_round_trips_bytewise() {
        let encoded = encode_param_value(-42.0, MavParamType::MAV_PARAM_TYPE_INT32).unwrap();
        let decoded = decode_param_value(encoded, MavParamType::MAV_PARAM_TYPE_INT32);
        assert_eq!(decoded, -42.0);
    }

    #[test]
    fn param_set_rejects_fractional_integer_value() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        let payload = serde_json::json!({
            "name": "SYS_PARAM",
            "value": 1.25,
            "paramType": "MAV_PARAM_TYPE_INT32",
        });

        let err = adapter.handle_param_set(Some(&payload)).unwrap_err();
        assert!(err.contains("Integer parameter requires an integer value"));
    }

    #[test]
    fn param_set_builds_frame_for_real32_param() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        let payload = serde_json::json!({
            "name": "MPC_XY_VEL_MAX",
            "value": 12.5,
            "paramType": "MAV_PARAM_TYPE_REAL32",
            "systemId": 2,
            "componentId": 1,
        });

        let frames = adapter.handle_param_set(Some(&payload)).unwrap();
        assert_eq!(frames.len(), 1);
        assert!(!frames[0].is_empty());
    }

    #[test]
    fn px4_heartbeat_requests_autopilot_version_once() {
        let mut adapter = MavlinkAdapter::new();
        let heartbeat = MavMessage::HEARTBEAT(mavlink::dialects::ardupilotmega::HEARTBEAT_DATA {
            autopilot: MavAutopilot::MAV_AUTOPILOT_PX4,
            ..Default::default()
        });
        let bytes = serialize_message(&heartbeat);

        let first = adapter.on_rx(&bytes, 0);
        let second = adapter.on_rx(&bytes, 0);

        assert_eq!(first.pending_tx.len(), 1);
        assert!(second.pending_tx.is_empty());

        let (frame, consumed) = extract_frame(&first.pending_tx[0]);
        assert_eq!(consumed, first.pending_tx[0].len());
        let frame = frame.expect("AUTOPILOT_VERSION request frame");
        match frame.msg {
            MavMessage::COMMAND_LONG(data) => {
                assert_eq!(
                    data.command,
                    mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_REQUEST_MESSAGE
                );
                assert_eq!(data.param1, AUTOPILOT_VERSION_MESSAGE_ID);
            }
            message => panic!("unexpected request message: {message:?}"),
        }
    }

    #[test]
    fn px4_autopilot_version_is_decoded_into_structured_output() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(255);
        adapter.target_component = Some(0);
        adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);
        adapter.autopilot_version_requested_targets.insert((255, 0));
        let encoded = (1_u32 << 24) | (15_u32 << 16) | (4_u32 << 8) | 192_u32;
        let version = MavMessage::AUTOPILOT_VERSION(
            mavlink::dialects::ardupilotmega::AUTOPILOT_VERSION_DATA {
                flight_sw_version: encoded,
                vendor_id: 26,
                product_id: 7,
                ..Default::default()
            },
        );

        let output = adapter.on_rx(&serialize_message(&version), 0);

        assert_eq!(output.mavlink_autopilot_versions.len(), 1);
        let event = &output.mavlink_autopilot_versions[0];
        assert_eq!(
            (event.major, event.minor, event.patch, event.version_type),
            (1, 15, 4, 192)
        );
        assert_eq!(event.flight_sw_version, encoded);
        assert_eq!(event.vendor_id, 26);
        assert_eq!(event.product_id, 7);
    }

    #[test]
    fn px4_parameter_refresh_retries_version_discovery() {
        let mut adapter = MavlinkAdapter::new();
        adapter.target_system = Some(1);
        adapter.target_component = Some(1);
        adapter.target_autopilot = Some(MavAutopilot::MAV_AUTOPILOT_PX4);

        let frames = adapter.handle_param_refresh().unwrap();

        assert_eq!(frames.len(), 2);
        let (request, _) = extract_frame(&frames[0]);
        assert!(matches!(
            request.expect("version request").msg,
            MavMessage::COMMAND_LONG(_)
        ));
        let (param_request, _) = extract_frame(&frames[1]);
        assert!(matches!(
            param_request.expect("parameter request").msg,
            MavMessage::PARAM_REQUEST_LIST(_)
        ));
    }
}
