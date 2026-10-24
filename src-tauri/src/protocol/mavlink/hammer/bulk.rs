use super::{
    metadata::{Info, Metadata},
    *,
};
use crate::session::types::MavlinkParameterTransferProgress;
use std::sync::Arc;

#[derive(Default)]
pub(super) struct BulkDownload {
    pub info: Option<Info>,
    pub metadata: Option<Arc<Metadata>>,
    pub bytes: Vec<u8>,
    snapshot_id: Option<u32>,
    restarts: u8,
}

impl BulkDownload {
    pub fn progress(&self) -> Option<MavlinkParameterTransferProgress> {
        let info = self.info.as_ref()?;
        Some(MavlinkParameterTransferProgress {
            phase: if self.metadata.is_some() {
                "values"
            } else {
                "metadata"
            }
            .into(),
            received_bytes: self.bytes.len(),
            total_bytes: if self.metadata.is_some() {
                info.value_bytes
            } else {
                info.compressed_bytes
            },
        })
    }
}

impl HammerClient {
    fn send_bulk(
        &mut self,
        operation: u8,
        offset: u32,
        request_id: u32,
        output: &mut ProtocolOutput,
    ) {
        let request = Request {
            request_id,
            offset,
            target_system: self.target.0,
            target_component: self.target.1,
            operation: FromPrimitive::from_u8(operation).unwrap(),
            ..Default::default()
        };
        self.transmit(request, output);
    }

    fn start_snapshot(&mut self, output: &mut ProtocolOutput) {
        let id = next_request_id();
        let job = self.bulk.as_mut().unwrap();
        job.bytes.clear();
        job.snapshot_id = Some(id);
        self.send_bulk(5, 0, id, output);
        self.status(
            "loading",
            Some("Reading current parameter values".into()),
            None,
            None,
            output,
        );
    }

    pub(super) fn bulk_response(
        &mut self,
        response: &Response,
        result: u8,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let operation = response.operation as u8;
        if operation == 3 && result == 9 {
            self.start_legacy(output);
            return Ok(());
        }
        if matches!(operation, 5 | 6) && result == 11 {
            let job = self.bulk.as_mut().ok_or("No active parameter snapshot")?;
            if job.restarts >= 2 {
                return Err(
                    "Parameter snapshot was repeatedly replaced; stop other readers and refresh"
                        .into(),
                );
            }
            job.restarts += 1;
            self.start_snapshot(output);
            return Ok(());
        }
        if result != 0 {
            return Err(format!("Parameter download: {}", result_message(result)));
        }
        if response.parameter != 0
            || response.mavtype as u8 != 0
            || response.element_count != 0
            || response.value_size != 0
        {
            return Err("Bulk parameter response contains single-parameter metadata".into());
        }
        if operation == 3 {
            let info = Info::read(response)?;
            let metadata = self.cache.get(&info)?;
            self.count = info.count;
            let job = self.bulk.as_mut().ok_or("No active parameter download")?;
            job.info = Some(info);
            job.metadata = metadata;
            if job.metadata.is_some() {
                self.start_snapshot(output);
            } else {
                self.send_bulk(4, 0, next_request_id(), output);
                self.status(
                    "loading",
                    Some("Reading parameter definitions".into()),
                    None,
                    None,
                    output,
                );
            }
            return Ok(());
        }
        let job = self.bulk.as_mut().ok_or("No active parameter download")?;
        let info = job.info.as_ref().ok_or("Missing parameter INFO")?;
        let expected = if operation == 4 {
            info.compressed_bytes
        } else {
            info.value_bytes
        };
        let length = response.length as usize;
        if response.param_count != info.count
            || response.total_size as usize != expected
            || length > response.data.len()
            || response.offset as usize != job.bytes.len()
            || job.bytes.len() + length > expected
            || length == 0 && job.bytes.len() < expected
        {
            return Err("Invalid, incomplete or changing parameter block".into());
        }
        job.bytes
            .try_reserve(length)
            .map_err(|_| "Could not allocate parameter download buffer")?;
        job.bytes.extend_from_slice(&response.data[..length]);
        if job.bytes.len() < expected {
            let offset = job.bytes.len() as u32;
            let id = if operation == 4 {
                next_request_id()
            } else {
                job.snapshot_id.ok_or("Missing snapshot ID")?
            };
            self.send_bulk(if operation == 4 { 4 } else { 6 }, offset, id, output);
            self.status("loading", None, None, None, output);
            return Ok(());
        }
        if operation == 4 {
            let json = info.decompress(&job.bytes)?;
            job.metadata = Some(self.cache.insert(info, &json)?);
            job.bytes = Vec::new();
            self.start_snapshot(output);
        } else {
            let records = job
                .metadata
                .as_ref()
                .ok_or("Missing parameter definitions")?
                .records(&job.bytes, self.target, now_millis())?;
            for record in records {
                self.records
                    .insert(record.parameter_id.unwrap(), record.clone());
                output
                    .protocol_events
                    .push(ProtocolEvent::MavlinkParameter(record));
            }
            self.definition_hash = Some(info.key());
            output
                .protocol_events
                .push(ProtocolEvent::MavlinkParameterDefinitions(
                    super::capabilities::event(
                        self.target,
                        self.definition_hash.clone(),
                        job.metadata.as_ref().unwrap().actuator_capabilities.clone(),
                    ),
                ));
            self.bulk = None;
            self.pending = None;
            self.status("ready", None, None, None, output);
        }
        Ok(())
    }
}
