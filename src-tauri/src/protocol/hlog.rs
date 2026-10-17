//! HLOG streaming adapter; schema, index, and disk queries have separate owners.
mod index;
mod messages;
mod query;
mod schema;
use super::message_history::MessageHistoryIndex;
use index::{HlogIndexedPoint, HlogPlotSeriesIndex};
use schema::{decode_record, parse_schema_text, DecodedHlogRecord, HlogSchema};

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
    SessionPlotQueryRequest, SessionPlotQueryResponse,
};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;

const HLOG_MAGIC: &[u8; 4] = b"HLOG";
const HLOG_FORMAT_VERSION: u16 = 2;
const FILE_HEADER_SIZE: usize = 32;
const RECORD_HEADER_SIZE: usize = 16;
const SCHEMA_RECORD_ID: u16 = 1;
const MAX_RECORDS_PER_ON_RX: usize = 400;
const MAX_BUFFERED_RECORD_BYTES: usize = RECORD_HEADER_SIZE + u16::MAX as usize;
// Compact event/archive fallback only. Active HLOG time plots query the disk
// index below and are not limited by this retained preview size.
const MAX_HLOG_SAMPLES_PER_CHANNEL: usize = 5000;
const HLOG_FILE_INDEX_STRIDE: u64 = 4096;
const MIN_PLOT_QUERY_POINTS: usize = 100;
const MAX_PLOT_QUERY_POINTS: usize = 100_000;
// Returning a modest raw window is both more faithful and still cheap enough
// for IPC/uPlot. Larger views stay bounded by the requested Min/Max budget.
const MAX_EXACT_PLOT_POINTS_PER_SERIES: usize = 50_000;
const MAX_PLOT_QUERY_CHANNELS: usize = 32;

#[derive(Debug, Clone, Copy)]
struct HlogSamplePoint {
    timestamp_ms: u64,
    value: f64,
}

#[derive(Debug, Clone, Copy)]
struct HlogFileIndexEntry {
    timestamp_us: u64,
    file_offset: u64,
}

enum HlogState {
    ReadingHeader,
    Records,
    Failed(String),
}

pub struct HlogAdapter {
    state: HlogState,
    buf: Vec<u8>,
    buf_file_offset: u64,
    source_path: Option<PathBuf>,
    schema: Option<Arc<HlogSchema>>,
    history: MessageHistoryIndex,
    history_schemas: Vec<(u64, Arc<HlogSchema>)>,
    schema_record_seen: bool,
    warned_records_without_schema: HashSet<u16>,
    known_channels: HashSet<String>,
    record_channel_keys: HashMap<u16, Vec<String>>,
    // Small compatibility preview for session events and .ugs archives.
    sample_buffers: HashMap<String, Vec<HlogSamplePoint>>,
    record_sample_strides: HashMap<u16, u64>,
    record_counts: HashMap<u16, u64>,
    latest_messages: HashMap<String, DecodedMessage>,
    // Multi-resolution summaries reference raw samples that remain in the
    // original HLOG file; expanded source points are never retained here.
    plot_series: HashMap<String, HlogPlotSeriesIndex>,
    plot_index_ready: bool,
    file_index: Vec<HlogFileIndexEntry>,
    file_data_record_count: u64,
    last_file_timestamp_us: Option<u64>,
    file_timestamps_monotonic: bool,
    completeness: InputCompleteness,
}

impl HlogAdapter {
    pub fn new() -> Self {
        Self {
            state: HlogState::ReadingHeader,
            buf: Vec::with_capacity(65536),
            buf_file_offset: 0,
            source_path: None,
            schema: None,
            history: MessageHistoryIndex::default(),
            history_schemas: Vec::new(),
            schema_record_seen: false,
            warned_records_without_schema: HashSet::new(),
            known_channels: HashSet::new(),
            record_channel_keys: HashMap::new(),
            sample_buffers: HashMap::new(),
            record_sample_strides: HashMap::new(),
            record_counts: HashMap::new(),
            latest_messages: HashMap::new(),
            plot_series: HashMap::new(),
            plot_index_ready: false,
            file_index: Vec::new(),
            file_data_record_count: 0,
            last_file_timestamp_us: None,
            file_timestamps_monotonic: true,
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

    fn parse_schema_record(&mut self, payload: &[u8], time_us: u64) -> ProtocolOutput {
        self.schema_record_seen = true;
        self.schema = None;
        let schema_end = payload
            .iter()
            .rposition(|byte| *byte != 0)
            .map_or(0, |index| index + 1);
        let schema_bytes = &payload[..schema_end];

        let schema_text = match std::str::from_utf8(schema_bytes) {
            Ok(text) => text,
            Err(error) => {
                self.completeness = InputCompleteness::Partial;
                return ProtocolOutput {
                    logs: vec![self.log_entry(
                        time_us / 1000,
                        LogLevel::Warn,
                        format!("HLOG schema is not valid UTF-8: {error}"),
                    )],
                    ..ProtocolOutput::new()
                };
            }
        };

        match parse_schema_text(schema_text) {
            Ok(schema) => {
                self.schema = Some(Arc::new(schema));
                ProtocolOutput {
                    decoded_messages: vec![DecodedMessage {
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
                    }],
                    ..ProtocolOutput::new()
                }
            }
            Err(error) => {
                self.completeness = InputCompleteness::Partial;
                ProtocolOutput {
                    logs: vec![self.log_entry(
                        time_us / 1000,
                        LogLevel::Warn,
                        format!("Failed to parse HLOG schema: {error}"),
                    )],
                    ..ProtocolOutput::new()
                }
            }
        }
    }

    fn try_parse_record(&mut self, offset: usize) -> Option<(ProtocolOutput, usize)> {
        if self.buf.len().saturating_sub(offset) < RECORD_HEADER_SIZE {
            return None;
        }

        let record_id = u16::from_le_bytes([self.buf[offset], self.buf[offset + 1]]);
        let payload_length =
            u16::from_le_bytes([self.buf[offset + 2], self.buf[offset + 3]]) as usize;
        let time_us = u64::from_le_bytes([
            self.buf[offset + 8],
            self.buf[offset + 9],
            self.buf[offset + 10],
            self.buf[offset + 11],
            self.buf[offset + 12],
            self.buf[offset + 13],
            self.buf[offset + 14],
            self.buf[offset + 15],
        ]);
        let payload_start = offset + RECORD_HEADER_SIZE;
        let payload_end = payload_start.checked_add(payload_length)?;
        if payload_end > self.buf.len() {
            return None;
        }
        let record_file_offset = self.buf_file_offset.saturating_add(offset as u64);

        let output = if record_id == SCHEMA_RECORD_ID {
            let payload = self.buf[payload_start..payload_end].to_vec();
            let output = self.parse_schema_record(&payload, time_us);
            if let Some(schema) = &self.schema {
                self.history_schemas
                    .push((record_file_offset, schema.clone()));
                self.history
                    .push("hlog.schema", time_us, record_file_offset);
            }
            output
        } else if let Some(decoded_result) = self
            .schema
            .as_ref()
            .and_then(|schema| schema.records.get(&record_id))
            .map(|definition| decode_record(definition, &self.buf[payload_start..payload_end]))
        {
            self.note_file_record(time_us, record_file_offset);
            match decoded_result {
                Ok(decoded) => self.record_data(record_id, time_us, record_file_offset, decoded),
                Err(error) => {
                    self.completeness = InputCompleteness::Partial;
                    ProtocolOutput {
                        logs: vec![self.log_entry(
                            time_us / 1000,
                            LogLevel::Warn,
                            format!("Failed to parse HLOG record {record_id}: {error}"),
                        )],
                        ..ProtocolOutput::new()
                    }
                }
            }
        } else {
            self.note_file_record(time_us, record_file_offset);
            let mut output = ProtocolOutput::new();
            if self.schema.is_none() && self.warned_records_without_schema.insert(record_id) {
                output.logs.push(self.log_entry(
                    time_us / 1000,
                    LogLevel::Warn,
                    format!(
                        "Skipping HLOG record {record_id} because no valid schema has been read"
                    ),
                ));
            }
            output
        };

        Some((output, payload_end))
    }

    fn record_data(
        &mut self,
        record_id: u16,
        time_us: u64,
        file_offset: u64,
        decoded: DecodedHlogRecord,
    ) -> ProtocolOutput {
        let timestamp_ms = time_us / 1000;
        let message_key = format!("hlog.{}", decoded.name);
        self.history.push(&message_key, time_us, file_offset);
        let record_count = self.record_counts.entry(record_id).or_insert(0);
        let record_index = *record_count;
        *record_count = record_count.saturating_add(1);
        let sample_stride = *self.record_sample_strides.entry(record_id).or_insert(1);
        let retain_sample = record_index % sample_stride == 0;

        let mut fields = Vec::with_capacity(decoded.values.len());
        let mut new_channels = Vec::new();
        for (local_key, value) in decoded.values {
            let channel_key = format!("{message_key}.{local_key}");
            fields.push(DecodedField::Number {
                key: channel_key.clone(),
                value,
                unit: None,
            });

            if self.known_channels.insert(channel_key.clone()) {
                self.record_channel_keys
                    .entry(record_id)
                    .or_default()
                    .push(channel_key.clone());
                new_channels.push(ChannelDescriptor {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    channel_key: channel_key.clone(),
                    display_name: local_key.clone(),
                    unit: None,
                    source_message_name: Some(message_key.clone()),
                    source_field_key: Some(local_key),
                    tags: Some(vec!["hlog".into()]),
                });
            }

            if retain_sample {
                self.sample_buffers
                    .entry(channel_key.clone())
                    .or_default()
                    .push(HlogSamplePoint {
                        timestamp_ms,
                        value,
                    });
            }

            self.plot_series
                .entry(channel_key)
                .or_default()
                .push(HlogIndexedPoint {
                    timestamp_us: time_us,
                    value,
                });
        }

        self.latest_messages.insert(
            message_key.clone(),
            DecodedMessage {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                message_key: message_key.clone(),
                message_name: message_key,
                timestamp_ms,
                fields,
                meta: Some(serde_json::json!({ "recordId": record_id, "timestampUs": time_us.to_string() })),
            },
        );

        if retain_sample {
            self.thin_record_samples_if_needed(record_id);
        }

        ProtocolOutput {
            new_channels,
            ..ProtocolOutput::new()
        }
    }

    fn thin_record_samples_if_needed(&mut self, record_id: u16) {
        let Some(channel_keys) = self.record_channel_keys.get(&record_id) else {
            return;
        };
        let over_limit = channel_keys.iter().any(|channel_key| {
            self.sample_buffers
                .get(channel_key)
                .is_some_and(|samples| samples.len() > MAX_HLOG_SAMPLES_PER_CHANNEL)
        });
        if !over_limit {
            return;
        }

        let stride = self.record_sample_strides.entry(record_id).or_insert(1);
        *stride = stride.saturating_mul(2).max(2);
        for channel_key in channel_keys {
            if let Some(samples) = self.sample_buffers.get_mut(channel_key) {
                let mut index = 0usize;
                samples.retain(|_| {
                    let keep = index % 2 == 0;
                    index += 1;
                    keep
                });
            }
        }
    }

    fn build_retained_sample_output(&self) -> Vec<ChannelSample> {
        let mut channel_keys = self.sample_buffers.keys().collect::<Vec<_>>();
        channel_keys.sort();
        let total_samples = self.sample_buffers.values().map(Vec::len).sum();
        let mut output = Vec::with_capacity(total_samples);
        for channel_key in channel_keys {
            if let Some(points) = self.sample_buffers.get(channel_key) {
                for point in points {
                    output.push(ChannelSample {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: point.timestamp_ms,
                        channel_key: channel_key.clone(),
                        value: point.value,
                    });
                }
            }
        }
        output
    }

    fn retained_samples_for_record(&self, record_id: u16) -> usize {
        self.record_channel_keys
            .get(&record_id)
            .into_iter()
            .flatten()
            .filter_map(|channel_key| self.sample_buffers.get(channel_key).map(Vec::len))
            .max()
            .unwrap_or(0)
    }

    fn build_latest_message_output(&self) -> Vec<DecodedMessage> {
        let mut messages = self
            .latest_messages
            .values()
            .map(|message| {
                let record_id = message
                    .meta
                    .as_ref()
                    .and_then(|meta| meta["recordId"].as_u64())
                    .unwrap_or(0) as u16;
                let mut message = message.clone();
                let record_count = self.history.count(&message.message_key);
                let sample_stride = self
                    .record_sample_strides
                    .get(&record_id)
                    .copied()
                    .unwrap_or(1);
                let rate_hz = self
                    .schema
                    .as_ref()
                    .and_then(|schema| schema.records.get(&record_id))
                    .and_then(|definition| definition.rate_hz);
                message.meta = Some(serde_json::json!({
                    "hlogRecordCount": record_count,
                    "recordId": record_id,
                    "rateHz": rate_hz,
                    "sampleStride": sample_stride,
                    "samplesPerChannel": self.retained_samples_for_record(record_id),
                }));
                message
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
            + self.file_index.capacity() * std::mem::size_of::<HlogFileIndexEntry>()
            + self
                .sample_buffers
                .iter()
                .map(|(key, values)| {
                    128 + key.capacity()
                        + values.capacity() * std::mem::size_of::<HlogSamplePoint>()
                })
                .sum::<usize>()
            + self
                .plot_series
                .iter()
                .map(|(key, index)| 128 + key.capacity() + index.memory_bytes())
                .sum::<usize>()
            + self
                .known_channels
                .iter()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
            + self
                .latest_messages
                .values()
                .map(super::memory::message_bytes)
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

        let mut output = ProtocolOutput::new();
        let mut offset = 0usize;
        let mut batch_records = 0usize;
        while batch_records < MAX_RECORDS_PER_ON_RX {
            let Some((record_output, new_offset)) = self.try_parse_record(offset) else {
                break;
            };
            merge_hlog_output(&mut output, record_output);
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
            merge_hlog_output(&mut final_output, output);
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
                self.finalize_plot_index();
                self.history.finalize();
                final_output
                    .decoded_messages
                    .extend(self.build_latest_message_output());
                final_output.channel_samples = self.build_retained_sample_output();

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

    fn query_plot_data(
        &self,
        request: &SessionPlotQueryRequest,
    ) -> Result<SessionPlotQueryResponse, String> {
        self.query_indexed_plot_data(request)
    }

    fn query_message(
        &self,
        request: &crate::session::types::SessionMessageQueryRequest,
    ) -> Result<crate::session::types::SessionMessageQueryResponse, String> {
        self.query_history_message(request)
    }

    fn set_source_path(&mut self, path: PathBuf) {
        self.history.set_source(path.clone());
        self.source_path = Some(path);
    }
}

fn merge_hlog_output(target: &mut ProtocolOutput, source: ProtocolOutput) {
    target.decoded_messages.extend(source.decoded_messages);
    target.new_channels.extend(source.new_channels);
    target.channel_samples.extend(source.channel_samples);
    target.logs.extend(source.logs);
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/hlog.rs"]
mod tests;
