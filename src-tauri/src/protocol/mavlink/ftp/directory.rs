use super::*;

const LOG_DIRECTORY: &[u8] = b"@MAV_LOG";

impl MavlinkAdapter {
    pub(super) fn ftp_list(&mut self) -> Vec<Vec<u8>> {
        self.catalog = Default::default();
        self.catalog.listing = true;
        self.ftp.listing.clear();
        self.download.pending_progress =
            Some(self.build_catalog_progress(RemoteLogDownloadState::Listing, None));
        vec![self.ftp_request(LIST, 0, LOG_DIRECTORY.len() as u8, LOG_DIRECTORY)]
    }

    pub(super) fn ftp_directory_reply(
        &mut self,
        reply: Reply<'_>,
        pending: Pending,
        output: &mut ProtocolOutput,
    ) {
        if reply.nak {
            if reply.data.first() == Some(&6) {
                self.ftp_listing_complete(output);
            } else {
                self.ftp_listing_failed(reply.error(), output);
            }
            return;
        }
        let result = self.ftp_collect_directory(reply.data).and_then(|count| {
            pending
                .offset
                .checked_add(count)
                .ok_or("Directory offset overflow".into())
        });
        match result {
            Ok(offset) => output.pending_tx.push(self.ftp_request(
                LIST,
                offset,
                LOG_DIRECTORY.len() as u8,
                LOG_DIRECTORY,
            )),
            Err(error) => self.ftp_listing_failed(error, output),
        }
    }

    fn ftp_collect_directory(&mut self, data: &[u8]) -> Result<u32, String> {
        let text = std::str::from_utf8(data).map_err(|_| "Invalid UTF-8 in log directory")?;
        if text.is_empty() || !text.ends_with('\0') {
            return Err("Malformed log directory page".into());
        }
        let mut count = 0;
        for entry in text[..text.len() - 1].split('\0') {
            count += 1; // Directories and skipped entries also advance the listing offset.
            let Some(file) = entry.strip_prefix('F') else {
                continue;
            };
            let (name, size) = file
                .rsplit_once('\t')
                .ok_or("Missing file size in log directory")?;
            let size = size.parse::<u32>().map_err(|_| "Invalid log file size")?;
            if !name.to_ascii_lowercase().ends_with(".hlg") {
                continue;
            }
            // The virtual directory exposes file names, never paths. Keep them safe on both host platforms.
            if name.len() + LOG_DIRECTORY.len() + 1 > 239
                || name
                    .chars()
                    .any(|c| c.is_control() || "/\\:<>\"|?*".contains(c))
                || name.ends_with(['.', ' '])
            {
                return Err("Invalid log file name in directory".into());
            }
            let id = match self.ftp.names.iter().find(|(_, old)| *old == name) {
                Some((id, _)) => *id,
                None => {
                    self.ftp.next_id = self
                        .ftp
                        .next_id
                        .checked_add(1)
                        .ok_or("Log identifier overflow")?;
                    self.ftp.names.insert(self.ftp.next_id, name.into());
                    self.ftp.next_id
                }
            };
            self.ftp.listing.insert(
                id,
                CollectedLogEntry {
                    log_id: id,
                    size_bytes: size as u64,
                    num_logs: 0,
                    last_log_num: 0,
                },
            );
        }
        Ok(count)
    }

    fn ftp_listing_complete(&mut self, output: &mut ProtocolOutput) {
        self.catalog.listing = false;
        self.catalog.entries = std::mem::take(&mut self.ftp.listing);
        self.ftp
            .names
            .retain(|id, _| self.catalog.entries.contains_key(id));
        let count = self.catalog.entries.len() as u32;
        let mut entries: Vec<_> = self
            .catalog
            .entries
            .values()
            .map(|entry| RemoteLogEntry {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                system_id: self.ftp.target.map(|target| target.0),
                component_id: self.ftp.target.map(|target| target.1),
                log_id: entry.log_id,
                file_name: self.remote_log_file_name(entry.log_id),
                size_bytes: entry.size_bytes,
                num_logs: count,
                last_log_num: 0,
            })
            .collect();
        entries.sort_by(|a, b| b.file_name.cmp(&a.file_name));
        output
            .protocol_events
            .push(ProtocolEvent::RemoteLogCatalog(entries));
        self.download.pending_progress =
            Some(self.build_catalog_progress(RemoteLogDownloadState::Idle, None));
        if self.deletion.batch.is_some() {
            self.finish_delete_batch(output, None);
        }
    }

    pub(super) fn ftp_listing_failed(&mut self, reason: String, output: &mut ProtocolOutput) {
        self.catalog.listing = false;
        self.ftp.listing.clear();
        output
            .protocol_events
            .push(ProtocolEvent::RemoteLogCatalog(Vec::new()));
        self.download.pending_progress =
            Some(self.build_catalog_progress(RemoteLogDownloadState::Error, Some(reason.clone())));
        if self.deletion.batch.is_some() {
            self.finish_delete_batch(output, Some(reason));
        }
    }

    pub(super) fn ftp_path(&self, log_id: u32) -> Result<String, String> {
        if !self.catalog.entries.contains_key(&log_id) {
            return Err("Refresh the log catalog first".into());
        }
        self.ftp
            .names
            .get(&log_id)
            .map(|name| format!("@MAV_LOG/{name}"))
            .ok_or("Log is not in the current directory".into())
    }

    pub(super) fn ftp_delete(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.ftp.busy()
            || self.download.active
            || self.catalog.listing
            || self.deletion.batch.is_some()
        {
            return Err("Finish the current log operation before deleting".into());
        }
        let ids = payload
            .and_then(|value| value.get("logIds"))
            .and_then(serde_json::Value::as_array)
            .ok_or("Missing logIds")?;
        if ids.is_empty() || ids.len() > 4096 {
            return Err("Select between 1 and 4096 logs".into());
        }
        let mut log_ids = Vec::new();
        for id in ids {
            let id = id
                .as_u64()
                .filter(|id| *id <= u32::MAX as u64)
                .ok_or("Invalid logId")? as u32;
            self.ftp_path(id)?;
            if !log_ids.contains(&id) {
                log_ids.push(id);
            }
        }
        self.deletion.batch = Some(RemoteLogDeleteBatch {
            log_ids,
            next_index: 0,
            completed_count: 0,
            current: None,
            deleted_log_ids: Vec::new(),
            failures: Vec::new(),
            awaiting_catalog_refresh: false,
        });
        let mut output = ProtocolOutput::new();
        self.ftp_next_delete(&mut output);
        Ok(output.pending_tx)
    }

    fn ftp_next_delete(&mut self, output: &mut ProtocolOutput) {
        let mut batch = self.deletion.batch.take().unwrap();
        if let Some(&log_id) = batch.log_ids.get(batch.next_index) {
            batch.next_index += 1;
            let path = self
                .ftp_path(log_id)
                .expect("Deletion ids checked against current catalog");
            let frame = self.ftp_request(REMOVE, 0, path.len() as u8, path.as_bytes());
            batch.current = Some(RemoteLogDeleteRequest {
                log_id,
                sequence: 0,
                frame: Vec::new(),
                sent_at_ms: 0,
                retry_count: 0,
            });
            self.deletion.pending_progress = Some(delete::build_delete_progress(
                &batch,
                RemoteLogDeleteState::Deleting,
                None,
            ));
            output.pending_tx.push(frame);
        } else {
            batch.current = None;
            batch.awaiting_catalog_refresh = true;
            self.deletion.pending_progress = Some(delete::build_delete_progress(
                &batch,
                RemoteLogDeleteState::Refreshing,
                None,
            ));
            output.pending_tx.extend(self.ftp_list());
        }
        self.deletion.batch = Some(batch);
    }

    pub(super) fn ftp_remove_reply(&mut self, reply: Reply<'_>, output: &mut ProtocolOutput) {
        let error = if reply.nak {
            Some((reply.data.first().copied(), reply.error()))
        } else if !reply.data.is_empty() {
            Some((None, "Malformed RemoveFile ACK".into()))
        } else {
            None
        };
        self.ftp_delete_result(error, output);
    }

    pub(super) fn ftp_delete_result(
        &mut self,
        error: Option<(Option<u8>, String)>,
        output: &mut ProtocolOutput,
    ) {
        let batch = self.deletion.batch.as_mut().unwrap();
        let log_id = batch.current.take().unwrap().log_id;
        batch.completed_count += 1;
        if let Some((error_code, message)) = error {
            batch.failures.push(RemoteLogDeleteFailure {
                log_id,
                error_code,
                message,
            });
        } else {
            batch.deleted_log_ids.push(log_id);
        }
        self.ftp_next_delete(output);
    }
}
