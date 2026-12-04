use crate::protocol::events::ProtocolEvent;

pub(crate) fn configure_parameter_cache(root: std::path::PathBuf) {
    hammer::configure_cache(root);
}
mod catalog;
mod download;
mod hammer;
mod parameters;
use download::log_request_count;
mod delete;
mod files;
mod ftp;
use files::remote_log_directory_for_extension;
mod codec;
#[cfg(test)]
use codec::extract_frame;
use codec::{
    build_autopilot_version_request, build_command_long, build_ftp_remove_file,
    extract_decoded_fields, extract_packet, serialize_message, Packet,
};
mod idle;
mod message_interval;
mod px4;
mod telemetry;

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
    /// Incomplete wire frames and emitted numeric channels.
    rx_buf: Vec<u8>,
    known_channels: HashSet<String>,
    target_system: Option<u8>,
    target_component: Option<u8>,
    target_autopilot: Option<MavAutopilot>,
    discovered_px4_targets: HashSet<(u8, u8)>,
    catalog: catalog::LogCatalogState,
    download: download::LogDownloadState,
    deletion: delete::LogDeletionState,
    ftp: ftp::FtpLogs,
    download_root: Option<PathBuf>,
    shell: Option<px4::shell::ShellSession>,
    actuator_test: hammer::ActuatorTest,
    parameters: parameters::ParameterState,
    message_intervals: message_interval::MessageIntervals,
}

impl MavlinkAdapter {
    pub fn new() -> Self {
        Self {
            rx_buf: Vec::with_capacity(4096),
            known_channels: std::collections::HashSet::new(),
            target_system: None,
            target_component: None,
            target_autopilot: None,
            discovered_px4_targets: HashSet::new(),
            catalog: Default::default(),
            download: Default::default(),
            deletion: Default::default(),
            ftp: Default::default(),
            download_root: None,
            shell: None,
            actuator_test: Default::default(),
            parameters: Default::default(),
            message_intervals: Default::default(),
        }
    }

    fn target_component(&self) -> u8 {
        self.target_component.unwrap_or(0)
    }
}

// ---------------------------------------------------------------------------
// ProtocolAdapter impl
// ---------------------------------------------------------------------------

impl ProtocolAdapter for MavlinkAdapter {
    fn retained_memory_bytes(&self) -> usize {
        self.rx_buf.capacity()
            + self
                .known_channels
                .iter()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
            + self.catalog.entries.capacity() * 128
            + self.download.missing.capacity() * 32
            + self.ftp.retained_bytes()
            + self.parameters.hammer.retained_bytes()
            + self.message_intervals.retained_bytes()
            + self
                .parameters
                .batch
                .as_ref()
                .map(|batch| batch.retained_bytes())
                .unwrap_or(0)
    }
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();
        output.protocol_events.append(&mut self.parameters.events);
        output
            .protocol_events
            .append(&mut self.message_intervals.events);

        self.rx_buf.extend_from_slice(bytes);

        loop {
            let (packet, consumed) = extract_packet(&self.rx_buf);

            if consumed == 0 {
                break;
            }

            let frame_opt = match packet {
                Some(Packet::Hammer(frame)) => {
                    self.handle_hammer_packet(frame, &mut output);
                    self.rx_buf.drain(..consumed);
                    continue;
                }
                Some(Packet::Standard(frame)) => Some(frame),
                None => None,
            };
            if let Some(frame) = frame_opt {
                let ts = now_millis();
                let header = frame.header();
                let msg_name = frame.msg.message_name().to_string();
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
                    MavMessage::COMMAND_ACK(data) => {
                        self.handle_message_interval_ack(data, &header, &mut output);
                    }
                    MavMessage::LOG_ENTRY(data)
                        if self.ftp.target.is_none() && self.log_source_matches(&header) =>
                    {
                        self.handle_log_entry(data);
                    }
                    MavMessage::LOG_DATA(data)
                        if self.ftp.target.is_none() && self.log_source_matches(&header) =>
                    {
                        self.handle_log_data(data);
                    }
                    MavMessage::FILE_TRANSFER_PROTOCOL(data) => {
                        suppress_decoded = if self.ftp.target.is_some() {
                            self.ftp_response(data, &header, &mut output)
                        } else {
                            self.handle_ftp_response(data, &header, &mut output)
                        };
                    }
                    MavMessage::PARAM_VALUE(data) => {
                        self.handle_param_value(data, &header, ts, &mut output);
                    }
                    MavMessage::SERIAL_CONTROL(data) => {
                        self.handle_shell_output(data, &header, &mut output);
                        suppress_decoded = data.device == mavlink::dialects::ardupilotmega::SerialControlDev::SERIAL_CONTROL_DEV_SHELL;
                    }
                    _ => {}
                }

                let is_download_payload =
                    matches!(&frame.msg, MavMessage::LOG_DATA(_)) && self.download.active;
                if is_download_payload || suppress_decoded {
                    self.rx_buf.drain(..consumed);
                    continue;
                }

                self.publish_target_metadata(&header, &frame.msg, ts, &mut output);
                self.publish_telemetry(
                    &header,
                    frame.msg.message_id(),
                    &msg_name,
                    ts,
                    extract_decoded_fields(&frame.msg),
                    &mut output,
                    false,
                );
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
            "mavlink.logs.refresh"
            | "mavlink.logs.download"
            | "mavlink.logs.cancel"
            | "mavlink.logs.delete" => self.handle_log_command(request),
            "mavlink.params.refresh" => self.start_parameter_refresh(request.payload.as_ref()),
            "mavlink.telemetry.interval" => self.set_message_interval(request.payload.as_ref()),
            "mavlink.params.cancel" => self.cancel_parameter_refresh(request.payload.as_ref()),
            "mavlink.params.set" => self.handle_param_set(request.payload.as_ref()),
            "mavlink.params.batch" => self.start_parameter_batch(request.payload.as_ref()),
            "mavlink.params.batch.cancel" => self.cancel_parameter_batch(request.payload.as_ref()),
            "mavlink.shell.open" | "mavlink.shell.write" | "mavlink.shell.close" => {
                self.handle_shell_command(request)
            }
            "mavlink.actuator-test.start"
            | "mavlink.actuator-test.update"
            | "mavlink.actuator-test.verify"
            | "mavlink.actuator-test.stop" => self.handle_actuator_test_command(request),
            _ => Err(format!("Unknown MAVLink command: {}", request.command_id)),
        }
    }

    fn on_idle(&mut self, timestamp_ms: u64) -> ProtocolOutput {
        let mut output = if self.ftp.target.is_some() {
            self.ftp_idle(timestamp_ms)
        } else {
            self.process_idle()
        };
        self.shell_idle(timestamp_ms, &mut output);
        self.parameter_idle(timestamp_ms, &mut output);
        self.message_interval_idle(timestamp_ms, &mut output);
        self.actuator_test_idle(timestamp_ms, &mut output);
        output
    }

    fn on_disconnect(&mut self) {
        self.cleanup_download();
        self.ftp = Default::default();
        self.catalog = Default::default();
        self.deletion = Default::default();
        self.shell = None;
        self.actuator_test = Default::default();
        self.parameters = Default::default();
        self.message_intervals = Default::default();
    }

    fn set_download_root(&mut self, root: PathBuf) {
        self.download_root = Some(root);
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/mavlink.rs"]
mod tests;
