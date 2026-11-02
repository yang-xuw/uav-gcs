use super::*;

impl MavlinkAdapter {
    pub(super) fn ftp_download(&mut self, log_id: u32) -> Result<Vec<Vec<u8>>, String> {
        if self.ftp.busy()
            || self.download.active
            || self.catalog.listing
            || self.deletion.batch.is_some()
        {
            return Err("Finish the current log operation before downloading".into());
        }
        let path = self.ftp_path(log_id)?;
        if self.download_root.is_none() {
            return Err("Download directory is not configured".into());
        }
        let size = self.catalog.entries[&log_id].size_bytes;
        self.download = download::LogDownloadState {
            log_id,
            active: true,
            expected_size: size,
            missing: vec![ByteRange {
                start: 0,
                end: size,
            }],
            ..Default::default()
        };
        self.ftp.batch_end = 0;
        self.queue_download_progress(RemoteLogDownloadState::Downloading);
        Ok(vec![self.ftp_request(
            OPEN,
            0,
            path.len() as u8,
            path.as_bytes(),
        )])
    }

    pub(super) fn ftp_cancel(&mut self) -> Result<Vec<Vec<u8>>, String> {
        if !self.download.active {
            return Err("No active download to cancel".into());
        }
        self.download.cancelled = true;
        let mut output = ProtocolOutput::new();
        // Wait for OpenFileRO's response so even cancellation during open can terminate its session.
        if self.ftp.session.is_some() && self.ftp.completion.is_none() {
            self.ftp_close(
                RemoteLogDownloadState::Cancelled,
                "Cancelled by user".into(),
                &mut output,
            );
        }
        Ok(output.pending_tx)
    }

    pub(super) fn ftp_transfer_reply(
        &mut self,
        reply: Reply<'_>,
        mut pending: Pending,
        output: &mut ProtocolOutput,
    ) {
        if reply.nak {
            if pending.opcode == BURST && reply.data.first() == Some(&6) {
                // EOF can arrive after dropped data. Repair those offsets before deciding completion.
                self.ftp.batch_end = self
                    .download
                    .expected_size
                    .min(pending.offset as u64 + BURST_PACKETS as u64 * 239);
                self.ftp_next_read(output);
            } else {
                self.ftp_close(RemoteLogDownloadState::Partial, reply.error(), output);
            }
            return;
        }
        if pending.opcode == OPEN {
            self.ftp.session = Some(reply.session); // Session zero is valid.
            if reply.data.len() != 4 {
                self.ftp_close(
                    RemoteLogDownloadState::Error,
                    "Malformed OpenFileRO size".into(),
                    output,
                );
                return;
            }
            let size = u32::from_le_bytes(reply.data.try_into().unwrap()) as u64;
            self.download.expected_size = size;
            self.download.missing = if size == 0 {
                Vec::new()
            } else {
                vec![ByteRange {
                    start: 0,
                    end: size,
                }]
            };
            if self.download.cancelled {
                self.ftp_close(
                    RemoteLogDownloadState::Cancelled,
                    "Cancelled by user".into(),
                    output,
                );
                return;
            }
            if let Err(error) = self.prepare_download_file(self.download.log_id, size) {
                self.ftp_close(RemoteLogDownloadState::Error, error, output);
                return;
            }
            self.queue_download_progress(RemoteLogDownloadState::Downloading);
            self.ftp_next_read(output);
            return;
        }
        let start = reply.offset as u64;
        let end = start + reply.data.len() as u64;
        let request_end = if pending.opcode == READ {
            pending.offset as u64 + pending.size as u64
        } else {
            pending.offset as u64 + BURST_PACKETS as u64 * pending.size as u64
        };
        if reply.data.is_empty()
            || start < pending.offset as u64
            || end > request_end
            || end > self.download.expected_size
        {
            self.ftp_close(
                RemoteLogDownloadState::Partial,
                "Invalid FTP file data range".into(),
                output,
            );
            return;
        }
        let result = self
            .download
            .file
            .as_mut()
            .ok_or_else(|| "Download file is not open".to_string())
            .and_then(|file| {
                file.seek(SeekFrom::Start(start))
                    .and_then(|_| file.write_all(reply.data))
                    .map_err(|error| format!("Failed to write log data: {error}"))
            });
        if let Err(error) = result {
            self.ftp_close(RemoteLogDownloadState::Error, error, output);
            return;
        }
        let received = self.download.received;
        self.update_missing_ranges(start, end);
        self.update_received_bytes();
        if self.download.received > received {
            pending.sent_at = now_millis();
            self.maybe_queue_download_progress(RemoteLogDownloadState::Downloading);
        }
        self.ftp.batch_end = self.ftp.batch_end.max(end);
        if pending.opcode == READ || reply.complete || self.download.missing.is_empty() {
            self.ftp_next_read(output);
        } else {
            self.ftp.pending = Some(pending);
        }
    }

    pub(super) fn ftp_next_read(&mut self, output: &mut ProtocolOutput) {
        let Some(range) = self.download.missing.first() else {
            self.ftp_close(RemoteLogDownloadState::Complete, String::new(), output);
            return;
        };
        let start = range.start;
        let repair = start < self.ftp.batch_end;
        let size = if repair {
            (range.end.min(self.ftp.batch_end) - start).min(239) as u8
        } else {
            239
        };
        if repair {
            self.queue_download_progress(RemoteLogDownloadState::Retrying);
        }
        output.pending_tx.push(self.ftp_request(
            if repair { READ } else { BURST },
            start as u32,
            size,
            &[],
        ));
    }

    pub(super) fn ftp_close(
        &mut self,
        state: RemoteLogDownloadState,
        reason: String,
        output: &mut ProtocolOutput,
    ) {
        self.ftp.pending = None;
        self.ftp.completion = Some(Completion { state, reason });
        if self.ftp.session.is_some() {
            self.queue_download_progress(RemoteLogDownloadState::Downloading);
            if let Some(progress) = self.download.pending_progress.as_mut() {
                progress.message = Some("Closing log file".into());
            }
            output.pending_tx.push(self.ftp_request(CLOSE, 0, 0, &[]));
        } else {
            self.ftp_finish_close(None, output);
        }
    }

    pub(super) fn ftp_finish_close(&mut self, error: Option<String>, output: &mut ProtocolOutput) {
        self.ftp.session = None;
        let Some(mut completion) = self.ftp.completion.take() else {
            return;
        };
        if let Some(error) = error {
            completion.state = RemoteLogDownloadState::Error;
            completion.reason = format!("Could not confirm FTP session closure: {error}");
        }
        match completion.state {
            RemoteLogDownloadState::Complete => self.finalize_download_complete(output),
            RemoteLogDownloadState::Error if self.download.file.is_none() => {
                self.finalize_download_error(output, completion.reason)
            }
            state => self.finalize_download_incomplete(output, &completion.reason, state),
        }
    }
}
