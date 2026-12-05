//! HLOG streaming adapter; numeric samples stream to the shared session cache.
mod messages;
mod schema;
use super::message_history::MessageHistoryIndex;
use schema::{decode_values, parse_schema_text, HlogRecordDefinition, HlogSchema};

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
};
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::path::PathBuf;
use std::sync::Arc;

const HLOG_MAGIC: &[u8; 4] = b"HLOG";
const HLOG_FORMAT_VERSION: u16 = 2;
const FILE_HEADER_SIZE: usize = 32;
const RECORD_HEADER_SIZE: usize = 16;
const SCHEMA_RECORD_ID: u16 = 1;
const MAX_RECORDS_PER_ON_RX: usize = 400;
const MAX_BUFFERED_RECORD_BYTES: usize = RECORD_HEADER_SIZE + u16::MAX as usize;
enum HlogState {
    ReadingHeader,
    Records,
    Failed(String),
}

/// Load state of one record definition in the active schema. A large log has
/// millions of records, so each one only decodes its scalars and appends them.
#[derive(Default)]
struct RecordState {
    /// Whether its channels have been announced.
    announced: bool,
    /// The parser batch whose sample series `slots` index.
    slots_batch: u64,
    slots: Vec<usize>,
    /// Source time of the latest record, whose scalars are in `values`.
    latest_time_us: Option<u64>,
    values: Vec<f64>,
}

impl RecordState {
    fn memory_bytes(&self) -> usize {
        64 + (self.slots.capacity() + self.values.capacity()) * 8
    }
}

/// The latest record of a message decoded with an earlier schema.
struct LatestRecord {
    schema: Arc<HlogSchema>,
    index: usize,
    time_us: u64,
    values: Vec<f64>,
}

pub struct HlogAdapter {
    state: HlogState,
    buf: Vec<u8>,
    buf_file_offset: u64,
    schema: Option<Arc<HlogSchema>>,
    /// One entry per definition of `schema`, in schema order.
    records: Vec<RecordState>,
    earlier_latest: HashMap<String, LatestRecord>,
    /// Counts `on_rx` calls; each returns a new set of sample series.
    batch: u64,
    history: MessageHistoryIndex,
    history_schemas: Vec<(u64, Arc<HlogSchema>)>,
    schema_record_seen: bool,
    warned_records_without_schema: HashSet<u16>,
    known_channels: HashSet<String>,
    completeness: InputCompleteness,
}

impl HlogAdapter {
    pub fn new() -> Self {
        Self {
            state: HlogState::ReadingHeader,
            buf: Vec::with_capacity(65536),
            buf_file_offset: 0,
            schema: None,
            records: Vec::new(),
            earlier_latest: HashMap::new(),
            batch: 0,
            history: MessageHistoryIndex::default(),
            history_schemas: Vec::new(),
            schema_record_seen: false,
            warned_records_without_schema: HashSet::new(),
            known_channels: HashSet::new(),
            completeness: InputCompleteness::Complete,
        }
    }

    fn try_parse_header(buf: &[u8]) -> Result<(), String> {
        debug_assert!(buf.len() >= FILE_HEADER_SIZE);
        if &buf[0..4] != HLOG_MAGIC {
            return Err("Invalid HLOG magic bytes".into());
        }
        let version = u16::from_le_bytes([buf[4], buf[5]]);
        if version != HLOG_FORMAT_VERSION {
            return Err(format!("Unsupported HLOG version: {version}"));
        }
        let header_size = u16::from_le_bytes([buf[6], buf[7]]) as usize;
        if header_size != FILE_HEADER_SIZE {
            return Err(format!("Unexpected HLOG header_size: {header_size}"));
        }
        let record_header_size = u16::from_le_bytes([buf[16], buf[17]]) as usize;
        if record_header_size != RECORD_HEADER_SIZE {
            return Err(format!(
                "Unexpected HLOG record_header_size: {record_header_size}"
            ));
        }
        Ok(())
    }

    fn parse_schema_record(&mut self, payload: &[u8], time_us: u64, output: &mut ProtocolOutput) {
        self.schema_record_seen = true;
        self.retire_schema();
        let schema_end = payload
            .iter()
            .rposition(|byte| *byte != 0)
            .map_or(0, |index| index + 1);
        let schema_bytes = &payload[..schema_end];

        let schema_text = match std::str::from_utf8(schema_bytes) {
            Ok(text) => text,
            Err(error) => {
                self.completeness = InputCompleteness::Partial;
                output.logs.push(self.log_entry(
                    time_us / 1000,
                    LogLevel::Warn,
                    format!("HLOG schema is not valid UTF-8: {error}"),
                ));
                return;
            }
        };

        match parse_schema_text(schema_text) {
            Ok(schema) => {
                self.records
                    .resize_with(schema.records.len(), RecordState::default);
                self.schema = Some(Arc::new(schema));
                output.decoded_messages.push(DecodedMessage {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    message_key: "hlog.schema".into(),
                    message_name: "hlog.schema".into(),
                    timestamp_ms: time_us / 1000,
                    fields: vec![DecodedField::String {
                        key: "schema".into(),
                        value: schema_text.to_string(),
                    }],
                    meta: None,
                });
            }
            Err(error) => {
                self.completeness = InputCompleteness::Partial;
                output.logs.push(self.log_entry(
                    time_us / 1000,
                    LogLevel::Warn,
                    format!("Failed to parse HLOG schema: {error}"),
                ));
            }
        }
    }

    /// Keeps the latest records of a replaced schema for the end-of-file summary.
    fn retire_schema(&mut self) {
        let Some(schema) = self.schema.take() else {
            return;
        };
        for (index, state) in self.records.drain(..).enumerate() {
            if let Some(time_us) = state.latest_time_us {
                self.earlier_latest.insert(
                    schema.records[index].message_key.clone(),
                    LatestRecord {
                        schema: schema.clone(),
                        index,
                        time_us,
                        values: state.values,
                    },
                );
            }
        }
    }

    /// Parses the record at `offset` into `output` and returns the offset after it.
    fn try_parse_record(&mut self, offset: usize, output: &mut ProtocolOutput) -> Option<usize> {
        if self.buf.len().saturating_sub(offset) < RECORD_HEADER_SIZE {
            return None;
        }

        let record_id = u16::from_le_bytes([self.buf[offset], self.buf[offset + 1]]);
        let payload_length =
            u16::from_le_bytes([self.buf[offset + 2], self.buf[offset + 3]]) as usize;
        let time_us = u64::from_le_bytes(self.buf[offset + 8..offset + 16].try_into().unwrap());
        let payload_start = offset + RECORD_HEADER_SIZE;
        let payload_end = payload_start.checked_add(payload_length)?;
        if payload_end > self.buf.len() {
            return None;
        }
        let record_file_offset = self.buf_file_offset.saturating_add(offset as u64);

        if record_id == SCHEMA_RECORD_ID {
            let payload = self.buf[payload_start..payload_end].to_vec();
            self.parse_schema_record(&payload, time_us, output);
            if let Some(schema) = &self.schema {
                self.history_schemas
                    .push((record_file_offset, schema.clone()));
                self.history
                    .push("hlog.schema", time_us, record_file_offset);
            }
        } else if let Some(index) = self
            .schema
            .as_ref()
            .and_then(|schema| schema.index(record_id))
        {
            let payload = payload_start..payload_end;
            if let Err(error) =
                self.record_data(index, time_us, record_file_offset, payload, output)
            {
                self.completeness = InputCompleteness::Partial;
                output.logs.push(self.log_entry(
                    time_us / 1000,
                    LogLevel::Warn,
                    format!("Failed to parse HLOG record {record_id}: {error}"),
                ));
            }
        } else if self.schema.is_none() && self.warned_records_without_schema.insert(record_id) {
            output.logs.push(self.log_entry(
                time_us / 1000,
                LogLevel::Warn,
                format!("Skipping HLOG record {record_id} because no valid schema has been read"),
            ));
        }

        Some(payload_end)
    }

    fn record_data(
        &mut self,
        index: usize,
        time_us: u64,
        file_offset: u64,
        payload: Range<usize>,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let schema = self
            .schema
            .as_deref()
            .expect("records decode with the active schema");
        let definition = &schema.records[index];
        let state = &mut self.records[index];
        decode_values(definition, &self.buf[payload], &mut state.values)?;
        state.latest_time_us = Some(time_us);
        self.history
            .push(&definition.message_key, time_us, file_offset);

        if !state.announced {
            state.announced = true;
            for value in &definition.values {
                if self.known_channels.insert(value.channel_key.clone()) {
                    output.new_channels.push(ChannelDescriptor {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        channel_key: value.channel_key.clone(),
                        display_name: value.local_key.clone(),
                        unit: None,
                        source_message_name: Some(definition.message_key.clone()),
                        source_field_key: Some(value.local_key.clone()),
                        tags: Some(vec!["hlog".into()]),
                    });
                }
            }
        }

        if state.slots_batch != self.batch {
            state.slots_batch = self.batch;
            state.slots.clear();
            state.slots.extend(
                definition
                    .values
                    .iter()
                    .map(|value| output.channel_samples.slot(&value.channel_key)),
            );
        }
        let timestamp_ms = time_us as f64 / 1000.0;
        for (&slot, &value) in state.slots.iter().zip(&state.values) {
            output.channel_samples.push_to(slot, timestamp_ms, value);
        }
        Ok(())
    }

    /// One summary message per record type: its latest values and record count.
    fn latest_message_output(&self) -> Vec<DecodedMessage> {
        let mut latest: HashMap<&str, (&HlogRecordDefinition, u64, &[f64])> = self
            .earlier_latest
            .values()
            .map(|record| {
                let definition = &record.schema.records[record.index];
                (
                    definition.message_key.as_str(),
                    (definition, record.time_us, &record.values[..]),
                )
            })
            .collect();
        if let Some(schema) = &self.schema {
            for (definition, state) in schema.records.iter().zip(&self.records) {
                if let Some(time_us) = state.latest_time_us {
                    latest.insert(
                        &definition.message_key,
                        (definition, time_us, &state.values),
                    );
                }
            }
        }
        let mut messages = latest
            .into_values()
            .map(|(definition, time_us, values)| DecodedMessage {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                message_key: definition.message_key.clone(),
                message_name: definition.message_key.clone(),
                timestamp_ms: time_us / 1000,
                fields: number_fields(definition, values),
                meta: Some(serde_json::json!({
                    "hlogRecordCount": self.history.count(&definition.message_key),
                    "recordId": definition.id,
                    "rateHz": definition.rate_hz,
                    "timestampUs": time_us.to_string(),
                })),
            })
            .collect::<Vec<_>>();
        messages.sort_by(|left, right| left.message_key.cmp(&right.message_key));
        messages
    }

    fn log_entry(&self, timestamp_ms: u64, level: LogLevel, message: String) -> SessionLogEntry {
        SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms,
            level,
            message,
        }
    }

    fn record_available(&self) -> bool {
        if self.buf.len() < RECORD_HEADER_SIZE {
            return false;
        }
        let length = u16::from_le_bytes([self.buf[2], self.buf[3]]) as usize;
        self.buf.len() >= RECORD_HEADER_SIZE + length
    }
}

impl ProtocolAdapter for HlogAdapter {
    fn retained_memory_bytes(&self) -> usize {
        self.buf.capacity()
            + self.history.memory_bytes()
            + self.history_schema_memory_bytes()
            + self
                .known_channels
                .iter()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
            + self
                .records
                .iter()
                .map(RecordState::memory_bytes)
                .sum::<usize>()
            + self
                .earlier_latest
                .iter()
                .map(|(key, record)| 128 + key.capacity() + record.values.capacity() * 8)
                .sum::<usize>()
    }
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        if matches!(self.state, HlogState::Failed(_)) {
            return ProtocolOutput::new();
        }
        self.buf.extend_from_slice(bytes);

        if matches!(self.state, HlogState::ReadingHeader) {
            if self.buf.len() < FILE_HEADER_SIZE {
                return ProtocolOutput::new();
            }
            match Self::try_parse_header(&self.buf[..FILE_HEADER_SIZE]) {
                Ok(()) => {
                    self.state = HlogState::Records;
                    self.buf.drain(..FILE_HEADER_SIZE);
                    self.buf_file_offset =
                        self.buf_file_offset.saturating_add(FILE_HEADER_SIZE as u64);
                }
                Err(error) => {
                    self.state = HlogState::Failed(error.clone());
                    return ProtocolOutput {
                        logs: vec![self.log_entry(
                            0,
                            LogLevel::Error,
                            format!("HLOG header rejected: {error}"),
                        )],
                        ..ProtocolOutput::new()
                    };
                }
            }
        }

        self.batch += 1;
        let mut output = ProtocolOutput::new();
        let mut offset = 0usize;
        let mut batch_records = 0usize;
        while batch_records < MAX_RECORDS_PER_ON_RX {
            let Some(new_offset) = self.try_parse_record(offset, &mut output) else {
                break;
            };
            offset = new_offset;
            batch_records += 1;
        }

        if offset > 0 {
            self.buf.drain(..offset);
            self.buf_file_offset = self.buf_file_offset.saturating_add(offset as u64);
        }

        if batch_records < MAX_RECORDS_PER_ON_RX && self.buf.len() > MAX_BUFFERED_RECORD_BYTES {
            self.completeness = InputCompleteness::Partial;
            output.logs.push(
                self.log_entry(
                    0,
                    LogLevel::Warn,
                    "HLOG parser buffer exceeded the maximum record size; discarding buffered data"
                        .into(),
                ),
            );
            self.buf_file_offset = self.buf_file_offset.saturating_add(self.buf.len() as u64);
            self.buf.clear();
        }

        output
    }

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        Err("HLOG parser does not support TX".into())
    }

    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        let mut final_output = ProtocolOutput::new();
        while self.has_pending_input() {
            let output = self.on_rx(&[], 0);
            final_output.append(output);
        }

        match &self.state {
            HlogState::Failed(reason) => Err(reason.clone()),
            HlogState::ReadingHeader => {
                if self.buf.is_empty() {
                    Err("Empty HLOG file".into())
                } else {
                    Err(format!(
                        "HLOG file too small ({} bytes; expected at least {})",
                        self.buf.len(),
                        FILE_HEADER_SIZE
                    ))
                }
            }
            HlogState::Records => {
                self.history.finalize();
                final_output
                    .decoded_messages
                    .extend(self.latest_message_output());

                if !self.buf.is_empty() {
                    self.completeness = InputCompleteness::Partial;
                    let message = if self.buf.len() < RECORD_HEADER_SIZE {
                        format!(
                            "HLOG file ended with {} bytes of an incomplete record header; trailing data ignored",
                            self.buf.len()
                        )
                    } else {
                        let expected_payload =
                            u16::from_le_bytes([self.buf[2], self.buf[3]]) as usize;
                        let available_payload = self.buf.len().saturating_sub(RECORD_HEADER_SIZE);
                        format!(
                            "HLOG file ended with an incomplete record payload ({available_payload}/{expected_payload} bytes); trailing record ignored"
                        )
                    };
                    final_output
                        .logs
                        .push(self.log_entry(0, LogLevel::Warn, message));
                }

                if !self.schema_record_seen {
                    self.completeness = InputCompleteness::Partial;
                    final_output.logs.push(self.log_entry(
                        0,
                        LogLevel::Warn,
                        "HLOG file does not contain a schema record".into(),
                    ));
                } else if self.schema.is_none() {
                    self.completeness = InputCompleteness::Partial;
                    final_output.logs.push(self.log_entry(
                        0,
                        LogLevel::Warn,
                        "HLOG file does not contain a valid schema".into(),
                    ));
                }

                Ok(InputCloseOutput {
                    output: final_output,
                    completeness: self.completeness,
                })
            }
        }
    }

    fn has_pending_input(&self) -> bool {
        match self.state {
            HlogState::ReadingHeader => self.buf.len() >= FILE_HEADER_SIZE,
            HlogState::Records => self.record_available(),
            HlogState::Failed(_) => false,
        }
    }

    fn query_message(
        &self,
        request: &crate::session::types::SessionMessageQueryRequest,
    ) -> Result<crate::session::types::SessionMessageQueryResponse, String> {
        self.query_history_message(request)
    }

    fn set_source_path(&mut self, path: PathBuf) {
        self.history.set_source(path);
    }
}

fn number_fields(definition: &HlogRecordDefinition, values: &[f64]) -> Vec<DecodedField> {
    definition
        .values
        .iter()
        .zip(values)
        .map(|(definition, &value)| DecodedField::Number {
            key: definition.channel_key.clone(),
            value,
            unit: None,
        })
        .collect()
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/hlog.rs"]
mod tests;
