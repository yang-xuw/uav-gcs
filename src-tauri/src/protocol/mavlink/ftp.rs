//! Hammer log transfer using the standard MAVLink FTP payload.
use super::*;
use mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA;
mod directory;
mod transfer;
mod wire;
use wire::*;

const TIMEOUT_MS: u64 = 1000;
const MAX_RETRIES: u8 = 3;
const BURST_PACKETS: u16 = 32;

#[cfg(test)]
#[path = "../../../../test/rust/protocol/mavlink/ftp_logs.rs"]
mod tests;

struct Pending {
    sequence: u16,
    opcode: u8,
    offset: u32,
    size: u8,
    frame: Vec<u8>,
    sent_at: u64,
    retries: u8,
}

struct Completion {
    state: RemoteLogDownloadState,
    reason: String,
}

#[derive(Default)]
pub(super) struct FtpLogs {
    pub target: Option<(u8, u8)>,
    pub names: HashMap<u32, String>,
    pending: Option<Pending>,
    next_sequence: u16,
    tx_sequence: u8,
    next_id: u32,
    listing: HashMap<u32, CollectedLogEntry>,
    session: Option<u8>,
    batch_end: u64,
    completion: Option<Completion>,
}

impl FtpLogs {
    pub fn busy(&self) -> bool {
        self.pending.is_some() || self.session.is_some()
    }
    pub fn retained_bytes(&self) -> usize {
        self.names
            .values()
            .map(|name| name.capacity() + 64)
            .sum::<usize>()
            + self.listing.capacity() * 64
            + self
                .pending
                .as_ref()
                .map_or(0, |pending| pending.frame.capacity())
    }
}

impl MavlinkAdapter {
    fn ftp_request(&mut self, opcode: u8, offset: u32, size: u8, data: &[u8]) -> Vec<u8> {
        let sequence = self.ftp.next_sequence;
        // Reserve the burst response sequence space, including out-of-order final packets.
        self.ftp.next_sequence = sequence.wrapping_add(if opcode == BURST {
            BURST_PACKETS + 1
        } else {
            2
        });
        let frame = encode(
            self.ftp.target.unwrap(),
            sequence,
            self.ftp.tx_sequence,
            self.ftp.session.unwrap_or(0),
            opcode,
            offset,
            size,
            data,
        );
        self.ftp.tx_sequence = self.ftp.tx_sequence.wrapping_add(1);
        self.ftp.pending = Some(Pending {
            sequence,
            opcode,
            offset,
            size,
            frame: frame.clone(),
            sent_at: now_millis(),
            retries: 0,
        });
        frame
    }

    pub(super) fn handle_log_command(
        &mut self,
        request: ProtocolTxRequest,
    ) -> Result<Vec<Vec<u8>>, String> {
        let payload = request.payload.as_ref();
        let requested_target = payload
            .map(|value| {
                let system = parameters::payload_u8(value, "systemId")?;
                let component = parameters::payload_u8(value, "componentId")?;
                match (system, component) {
                    (None, None) => Ok(None),
                    (Some(system), Some(component)) if system > 0 && component > 0 => {
                        Ok(Some((system, component)))
                    }
                    _ => Err("Select a flight controller system and component".to_string()),
                }
            })
            .transpose()?
            .flatten();
        if request.command_id == "mavlink.logs.refresh" {
            if self.ftp.busy()
                || self.download.active
                || self.catalog.listing
                || self.deletion.batch.is_some()
            {
                return Err("Finish the current log operation before refreshing".into());
            }
            let ftp = payload
                .and_then(|value| value.get("protocol"))
                .and_then(serde_json::Value::as_str)
                == Some("ftp");
            if ftp {
                let (system, component) = requested_target.ok_or("Select a flight controller")?;
                if self.ftp.target != Some((system, component)) {
                    self.ftp.names.clear();
                }
                self.ftp.target = Some((system, component));
                return Ok(self.ftp_list());
            }
            self.ftp.target = None;
            self.ftp.names.clear();
            self.catalog.target = requested_target.or(self
                .target_system
                .map(|system| (system, self.target_component())));
            return self.handle_refresh();
        }
        if requested_target.is_some() && requested_target != self.log_target() {
            return Err("Refresh the selected device's catalog first".into());
        }
        if request.command_id == "mavlink.logs.cancel" {
            if let Some(log_id) = payload.and_then(|value| value.get("logId")) {
                if log_id.as_u64() != Some(self.download.log_id as u64) {
                    return Err("The selected log download is no longer active".into());
                }
            }
        }
        if self.ftp.target.is_some() {
            return match request.command_id.as_str() {
                "mavlink.logs.download" => {
                    let id = payload
                        .and_then(|value| value.get("logId"))
                        .and_then(serde_json::Value::as_u64)
                        .filter(|id| *id <= u32::MAX as u64)
                        .ok_or("Missing logId")? as u32;
                    self.ftp_download(id)
                }
                "mavlink.logs.cancel" => self.ftp_cancel(),
                "mavlink.logs.delete" => self.ftp_delete(payload),
                _ => Err("Unknown log command".into()),
            };
        }
        match request.command_id.as_str() {
            "mavlink.logs.download" => {
                let id = payload
                    .and_then(|value| value.get("logId"))
                    .and_then(serde_json::Value::as_u64)
                    .filter(|id| *id <= u16::MAX as u64)
                    .ok_or("Missing or invalid logId")? as u32;
                self.handle_download(id)
            }
            "mavlink.logs.cancel" => self.handle_cancel(),
            "mavlink.logs.delete" => self.handle_delete_logs(payload),
            _ => Err("Unknown log command".into()),
        }
    }

    pub(super) fn ftp_response(
        &mut self,
        message: &FILE_TRANSFER_PROTOCOL_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) -> bool {
        if self.ftp.target != Some((header.system_id, header.component_id))
            || (
                message.target_network,
                message.target_system,
                message.target_component,
            ) != (0, 255, 190)
        {
            return false;
        }
        let Some(reply) = Reply::decode(&message.payload) else {
            return true;
        };
        let Some(pending) = self.ftp.pending.as_ref() else {
            return true;
        };
        let distance = reply.sequence.wrapping_sub(pending.sequence);
        if reply.request != pending.opcode
            || distance == 0
            || distance
                > if pending.opcode == BURST {
                    BURST_PACKETS
                } else {
                    1
                }
        {
            return true;
        }
        if matches!(pending.opcode, READ | BURST | CLOSE) && Some(reply.session) != self.ftp.session
        {
            return true;
        }
        if matches!(pending.opcode, LIST | READ) && reply.offset != pending.offset {
            return true;
        }
        let pending = self.ftp.pending.take().unwrap();
        match pending.opcode {
            LIST => self.ftp_directory_reply(reply, pending, output),
            REMOVE => self.ftp_remove_reply(reply, output),
            CLOSE => {
                let error = if reply.nak && reply.data.first() != Some(&4) {
                    Some(reply.error())
                } else if !reply.nak && !reply.data.is_empty() {
                    Some("Malformed TerminateSession ACK".into())
                } else {
                    None
                };
                self.ftp_finish_close(error, output);
            }
            _ => self.ftp_transfer_reply(reply, pending, output),
        }
        self.ftp_emit_progress(output);
        true
    }

    fn ftp_emit_progress(&mut self, output: &mut ProtocolOutput) {
        if let Some(progress) = self.download.pending_progress.take() {
            output
                .protocol_events
                .push(ProtocolEvent::RemoteLogDownload(progress));
        }
        if let Some(progress) = self.deletion.pending_progress.take() {
            output
                .protocol_events
                .push(ProtocolEvent::RemoteLogDelete(progress));
        }
        for event in &mut output.protocol_events {
            match event {
                ProtocolEvent::RemoteLogDownload(progress) => {
                    progress.system_id = self.ftp.target.map(|target| target.0);
                    progress.component_id = self.ftp.target.map(|target| target.1);
                }
                ProtocolEvent::RemoteLogDelete(progress) => {
                    progress.system_id = self.ftp.target.map(|target| target.0);
                    progress.component_id = self.ftp.target.map(|target| target.1);
                }
                _ => {}
            }
        }
    }

    pub(super) fn ftp_idle(&mut self, now: u64) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();
        self.ftp_emit_progress(&mut output);
        let Some(mut pending) = self.ftp.pending.take() else {
            return output;
        };
        if now.saturating_sub(pending.sent_at) < TIMEOUT_MS {
            self.ftp.pending = Some(pending);
            return output;
        }
        if pending.opcode == BURST {
            self.ftp.batch_end = self
                .ftp
                .batch_end
                .max((pending.offset as u64 + 239).min(self.download.expected_size));
            self.ftp_next_read(&mut output);
        } else if pending.retries < MAX_RETRIES {
            pending.retries += 1;
            pending.sent_at = now;
            output.pending_tx.push(pending.frame.clone());
            self.ftp.pending = Some(pending);
        } else {
            let reason = format!(
                "FTP operation {} timed out after {MAX_RETRIES} retries",
                pending.opcode
            );
            match pending.opcode {
                LIST => self.ftp_listing_failed(reason, &mut output),
                REMOVE => self.ftp_delete_result(Some((None, reason)), &mut output),
                CLOSE => self.ftp_finish_close(Some(reason), &mut output),
                _ => self.ftp_close(RemoteLogDownloadState::Partial, reason, &mut output),
            }
        }
        self.ftp_emit_progress(&mut output);
        output
    }
}
