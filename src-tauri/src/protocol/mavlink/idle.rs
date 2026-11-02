//! Timeout-driven work for the protocol adapter.
use super::*;

impl MavlinkAdapter {
    pub(super) fn process_idle(&mut self) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();

        if let Some(progress) = self.deletion.pending_progress.take() {
            output
                .protocol_events
                .push(ProtocolEvent::RemoteLogDelete(progress));
        }

        self.process_delete_timeout(&mut output);

        // Catalog completion timeout.
        if self.catalog.listing && self.catalog.has_entries && self.catalog.last_entry_ms > 0 {
            let elapsed = now_millis().saturating_sub(self.catalog.last_entry_ms);
            if elapsed >= CATALOG_TIMEOUT_MS {
                self.catalog.listing = false;
                self.catalog.pending_emit = true;
            }
        }

        // Catalog listing timeout (no entries at all).
        if self.catalog.listing && !self.catalog.has_entries && self.catalog.start_ms > 0 {
            let elapsed = now_millis().saturating_sub(self.catalog.start_ms);
            if elapsed >= CATALOG_TIMEOUT_MS * 2 {
                // No entries and no explicit empty — treat as error.
                self.catalog.listing = false;
                output
                    .protocol_events
                    .push(ProtocolEvent::RemoteLogCatalog(Vec::new()));
                output.logs.push(SessionLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: now_millis(),
                    level: LogLevel::Error,
                    message: "Catalog refresh timed out with no response".into(),
                });
                self.download.pending_progress = Some(self.build_catalog_progress(
                    RemoteLogDownloadState::Error,
                    Some("Catalog refresh timed out".into()),
                ));
                if self
                    .deletion
                    .batch
                    .as_ref()
                    .is_some_and(|batch| batch.awaiting_catalog_refresh)
                {
                    self.finish_delete_batch(&mut output, Some("Catalog refresh timed out".into()));
                }
            }
        }

        // Emit pending catalog.
        if self.catalog.pending_emit {
            self.catalog.pending_emit = false;
            self.catalog.emitted = true;
            let mut entries: Vec<RemoteLogEntry> = self
                .catalog
                .entries
                .values()
                .map(|e| RemoteLogEntry {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    log_id: e.log_id,
                    system_id: self.log_target().map(|target| target.0),
                    component_id: self.log_target().map(|target| target.1),
                    file_name: self.remote_log_file_name(e.log_id),
                    size_bytes: e.size_bytes,
                    num_logs: e.num_logs,
                    last_log_num: e.last_log_num,
                })
                .collect();
            entries.sort_by_key(|entry| std::cmp::Reverse(entry.log_id)); // newest first
            output
                .protocol_events
                .push(ProtocolEvent::RemoteLogCatalog(entries));
            self.download.pending_progress =
                Some(self.build_catalog_progress(RemoteLogDownloadState::Idle, None));
            if self
                .deletion
                .batch
                .as_ref()
                .is_some_and(|batch| batch.awaiting_catalog_refresh)
            {
                self.finish_delete_batch(&mut output, None);
            }
        }

        if self.download.active {
            if let Some(error) = self.download.io_error.take() {
                self.finalize_download_error(&mut output, error);
            }
        }

        // Download timeout and retry.
        if self.download.active && !self.download.cancelled {
            let elapsed = now_millis().saturating_sub(self.download.last_progress_ms);

            if self.download.missing.is_empty() {
                // All data received — complete.
                self.finalize_download_complete(&mut output);
            } else if elapsed >= DOWNLOAD_STALL_TIMEOUT_MS {
                if self.download.retry_count >= MAX_RETRY_ROUNDS {
                    // Retries exhausted — save partial.
                    self.finalize_download_incomplete(
                        &mut output,
                        "Retry budget exhausted",
                        RemoteLogDownloadState::Partial,
                    );
                } else {
                    // Retry first missing range.
                    self.download.retry_count += 1;
                    self.download.last_progress_ms = now_millis();

                    let retry_ranges = self
                        .download
                        .missing
                        .iter()
                        .take(DOWNLOAD_RETRY_RANGES_PER_ROUND)
                        .cloned()
                        .collect::<Vec<_>>();

                    if !retry_ranges.is_empty() {
                        let (target_system, target_component) = self.log_target().unwrap_or((1, 0));
                        let first_range = retry_ranges.first().cloned();
                        let last_range = retry_ranges.last().cloned();

                        for range in &retry_ranges {
                            let msg = MavMessage::LOG_REQUEST_DATA(
                                mavlink::dialects::ardupilotmega::LOG_REQUEST_DATA_DATA {
                                    target_system,
                                    target_component,
                                    id: self.download.log_id as u16,
                                    ofs: range.start as u32,
                                    count: log_request_count(range.end - range.start),
                                },
                            );
                            self.download.requests_sent += 1;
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
                                    self.download.retry_count,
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
        if self.download.active && self.download.cancelled {
            self.download.cancelled = false; // consume the flag
            if self.download.received > 0 {
                self.finalize_download_incomplete(
                    &mut output,
                    "Cancelled by user",
                    RemoteLogDownloadState::Cancelled,
                );
            } else {
                let log_id = self.download.log_id;
                let expected_size = self.download.expected_size;
                self.cleanup_download();
                self.download.pending_progress = Some(RemoteLogDownloadProgress {
                    system_id: self.log_target().map(|target| target.0),
                    component_id: self.log_target().map(|target| target.1),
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
        if let Some(progress) = self.download.pending_progress.take() {
            output
                .protocol_events
                .push(ProtocolEvent::RemoteLogDownload(progress));
        }

        output
    }
}
