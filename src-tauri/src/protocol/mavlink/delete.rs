//! Serial MAVLink FTP deletion state machine.
use super::*;

#[derive(Default)]
pub(super) struct LogDeletionState {
    pub(super) next_sequence: u16,
    pub(super) batch: Option<RemoteLogDeleteBatch>,
    pub(super) pending_progress: Option<RemoteLogDeleteProgress>,
}

impl MavlinkAdapter {
    pub(super) fn handle_delete_logs(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.catalog.listing {
            return Err("Cannot delete logs while catalog refresh is active".into());
        }
        if self.download.active {
            return Err("Cannot delete logs while a download is active".into());
        }
        if self.deletion.batch.is_some() {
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
            if !self.catalog.entries.contains_key(&log_id) {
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
        self.deletion.pending_progress = Some(build_delete_progress(
            &batch,
            RemoteLogDeleteState::Deleting,
            Some(format!("Deleting log {}", first_log_id)),
        ));
        self.deletion.batch = Some(batch);

        Ok(vec![first_frame])
    }
    pub(super) fn build_delete_request(
        &mut self,
        log_id: u32,
        target_system: u8,
        target_component: u8,
    ) -> Result<RemoteLogDeleteRequest, String> {
        let sequence = self.deletion.next_sequence;
        self.deletion.next_sequence = self.deletion.next_sequence.wrapping_add(1);
        let frame = build_ftp_remove_file(target_system, target_component, sequence, log_id)?;
        Ok(RemoteLogDeleteRequest {
            log_id,
            sequence,
            frame,
            sent_at_ms: now_millis(),
            retry_count: 0,
        })
    }
    pub(super) fn continue_delete_batch(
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
                    output.protocol_events.push(ProtocolEvent::RemoteLogDelete(
                        build_delete_progress(
                            &batch,
                            RemoteLogDeleteState::Deleting,
                            Some(format!("Deleting log {}", log_id)),
                        ),
                    ));
                    self.deletion.batch = Some(batch);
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
            .protocol_events
            .push(ProtocolEvent::RemoteLogDelete(build_delete_progress(
                &batch,
                RemoteLogDeleteState::Refreshing,
                Some("Deletion batch finished; refreshing the catalog once".into()),
            )));
        self.deletion.batch = Some(batch);

        match self.begin_catalog_refresh() {
            Ok(frames) => output.pending_tx.extend(frames),
            Err(error) => self.finish_delete_batch(output, Some(error)),
        }
    }
    pub(super) fn finish_delete_batch(
        &mut self,
        output: &mut ProtocolOutput,
        forced_error: Option<String>,
    ) {
        let Some(batch) = self.deletion.batch.take() else {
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
            .protocol_events
            .push(ProtocolEvent::RemoteLogDelete(build_delete_progress(
                &batch,
                state,
                Some(message.clone()),
            )));
        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: now_millis(),
            level,
            message,
        });
    }
    pub(super) fn handle_ftp_response(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) -> bool {
        let Some(mut batch) = self.deletion.batch.take() else {
            return false;
        };
        if batch.awaiting_catalog_refresh {
            self.deletion.batch = Some(batch);
            return false;
        }
        let Some(current) = batch.current.as_ref() else {
            self.deletion.batch = Some(batch);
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
            self.deletion.batch = Some(batch);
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
    pub(super) fn process_delete_timeout(&mut self, output: &mut ProtocolOutput) {
        let Some(mut batch) = self.deletion.batch.take() else {
            return;
        };
        if batch.awaiting_catalog_refresh {
            self.deletion.batch = Some(batch);
            return;
        }
        let Some(current) = batch.current.as_mut() else {
            self.deletion.batch = Some(batch);
            return;
        };
        if now_millis().saturating_sub(current.sent_at_ms) < FTP_DELETE_RESPONSE_TIMEOUT_MS {
            self.deletion.batch = Some(batch);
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
                .protocol_events
                .push(ProtocolEvent::RemoteLogDelete(build_delete_progress(
                    &batch,
                    RemoteLogDeleteState::Deleting,
                    Some(format!(
                        "Retrying log {} ({}/{})",
                        retry_log_id, retry_count, FTP_DELETE_MAX_RETRIES
                    )),
                )));
            self.deletion.batch = Some(batch);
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
}

pub(super) fn build_delete_progress(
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

pub(super) fn ftp_error_message(error_code: u8, errno: Option<u8>) -> String {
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
