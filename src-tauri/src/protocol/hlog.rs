use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
    SessionPlotPoint, SessionPlotQueryRequest, SessionPlotQueryResponse, SessionPlotSeries,
};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufReader, ErrorKind, Read, Seek, SeekFrom};
use std::path::PathBuf;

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
const HLOG_PLOT_BASE_BUCKET_SAMPLES: usize = 64;
const HLOG_PLOT_LEVEL_FANOUT: usize = 4;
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
struct HlogIndexedPoint {
    timestamp_us: u64,
    value: f64,
}

#[derive(Debug, Clone, Copy)]
struct HlogPlotSummary {
    start_time_us: u64,
    end_time_us: u64,
    sample_count: u64,
    min: HlogIndexedPoint,
    max: HlogIndexedPoint,
}

impl HlogPlotSummary {
    fn from_points(points: &[HlogIndexedPoint]) -> Self {
        debug_assert!(!points.is_empty());
        let mut min = points[0];
        let mut max = points[0];
        for point in &points[1..] {
            if point.value < min.value {
                min = *point;
            }
            if point.value > max.value {
                max = *point;
            }
        }
        Self {
            start_time_us: points[0].timestamp_us,
            end_time_us: points[points.len() - 1].timestamp_us,
            sample_count: points.len() as u64,
            min,
            max,
        }
    }

    fn merge(summaries: &[Self]) -> Self {
        debug_assert!(!summaries.is_empty());
        let mut min = summaries[0].min;
        let mut max = summaries[0].max;
        let mut sample_count = 0u64;
        for summary in summaries {
            sample_count = sample_count.saturating_add(summary.sample_count);
            if summary.min.value < min.value {
                min = summary.min;
            }
            if summary.max.value > max.value {
                max = summary.max;
            }
        }
        Self {
            start_time_us: summaries[0].start_time_us,
            end_time_us: summaries[summaries.len() - 1].end_time_us,
            sample_count,
            min,
            max,
        }
    }
}

#[derive(Debug, Default)]
struct HlogPlotSeriesIndex {
    total_sample_count: u64,
    first_time_us: Option<u64>,
    last_time_us: Option<u64>,
    pending_base_points: Vec<HlogIndexedPoint>,
    levels: Vec<Vec<HlogPlotSummary>>,
    base_prefix_counts: Vec<u64>,
    finalized: bool,
}

impl HlogPlotSeriesIndex {
    fn push(&mut self, point: HlogIndexedPoint) {
        if !point.value.is_finite() {
            return;
        }
        self.total_sample_count = self.total_sample_count.saturating_add(1);
        self.first_time_us.get_or_insert(point.timestamp_us);
        self.last_time_us = Some(point.timestamp_us);
        self.pending_base_points.push(point);
        if self.pending_base_points.len() >= HLOG_PLOT_BASE_BUCKET_SAMPLES {
            self.flush_base_bucket();
        }
    }

    fn flush_base_bucket(&mut self) {
        if self.pending_base_points.is_empty() {
            return;
        }
        let summary = HlogPlotSummary::from_points(&self.pending_base_points);
        if self.levels.is_empty() {
            self.levels.push(Vec::new());
        }
        self.levels[0].push(summary);
        self.pending_base_points.clear();
    }

    fn finalize(&mut self) {
        if self.finalized {
            return;
        }
        self.flush_base_bucket();
        if self.levels.is_empty() {
            self.finalized = true;
            return;
        }

        loop {
            let previous = self.levels.last().expect("plot level should exist");
            if previous.len() <= 1 {
                break;
            }
            let next = previous
                .chunks(HLOG_PLOT_LEVEL_FANOUT)
                .map(HlogPlotSummary::merge)
                .collect::<Vec<_>>();
            self.levels.push(next);
        }

        self.base_prefix_counts = Vec::with_capacity(self.levels[0].len() + 1);
        self.base_prefix_counts.push(0);
        let mut total = 0u64;
        for summary in &self.levels[0] {
            total = total.saturating_add(summary.sample_count);
            self.base_prefix_counts.push(total);
        }
        self.finalized = true;
    }

    fn overlap_bounds(
        summaries: &[HlogPlotSummary],
        start_time_us: u64,
        end_time_us: u64,
    ) -> (usize, usize) {
        let mut low = 0usize;
        let mut high = summaries.len();
        while low < high {
            let mid = (low + high) / 2;
            if summaries[mid].end_time_us < start_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        let start = low;

        low = start;
        high = summaries.len();
        while low < high {
            let mid = (low + high) / 2;
            if summaries[mid].start_time_us <= end_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        (start, low)
    }

    fn estimated_visible_count(&self, start_time_us: u64, end_time_us: u64) -> u64 {
        let Some(base) = self.levels.first() else {
            return 0;
        };
        let (start, end) = Self::overlap_bounds(base, start_time_us, end_time_us);
        self.base_prefix_counts
            .get(end)
            .copied()
            .unwrap_or(self.total_sample_count)
            .saturating_sub(
                self.base_prefix_counts
                    .get(start)
                    .copied()
                    .unwrap_or_default(),
            )
    }

    fn summarized_points(
        &self,
        start_time_us: u64,
        end_time_us: u64,
        target_points: usize,
    ) -> Vec<SessionPlotPoint> {
        let Some(_) = self.levels.first() else {
            return Vec::new();
        };

        let mut selected_level = self.levels.len() - 1;
        for (level_index, summaries) in self.levels.iter().enumerate() {
            let (start, end) = Self::overlap_bounds(summaries, start_time_us, end_time_us);
            if end.saturating_sub(start).saturating_mul(2) <= target_points {
                selected_level = level_index;
                break;
            }
        }

        let summaries = &self.levels[selected_level];
        let (start, end) = Self::overlap_bounds(summaries, start_time_us, end_time_us);
        let mut points = Vec::with_capacity(end.saturating_sub(start).saturating_mul(2));
        for summary in &summaries[start..end] {
            let (first, second) = if summary.min.timestamp_us <= summary.max.timestamp_us {
                (summary.min, summary.max)
            } else {
                (summary.max, summary.min)
            };
            points.push(SessionPlotPoint {
                timestamp_us: first.timestamp_us,
                value: first.value,
            });
            if second.timestamp_us != first.timestamp_us || second.value != first.value {
                points.push(SessionPlotPoint {
                    timestamp_us: second.timestamp_us,
                    value: second.value,
                });
            }
        }
        points
    }
}

#[derive(Debug, Clone, Copy)]
struct HlogFileIndexEntry {
    timestamp_us: u64,
    file_offset: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HlogScalarType {
    Float,
    Uint8,
    Uint16,
    Uint32,
    Int8,
    Int16,
    Int32,
}

impl HlogScalarType {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "float" => Ok(Self::Float),
            "uint8" => Ok(Self::Uint8),
            "uint16" => Ok(Self::Uint16),
            "uint32" => Ok(Self::Uint32),
            "int8" => Ok(Self::Int8),
            "int16" => Ok(Self::Int16),
            "int32" => Ok(Self::Int32),
            _ => Err(format!("Unsupported HLOG field type: {value}")),
        }
    }

    fn size(self) -> usize {
        match self {
            Self::Float | Self::Uint32 | Self::Int32 => 4,
            Self::Uint16 | Self::Int16 => 2,
            Self::Uint8 | Self::Int8 => 1,
        }
    }
}

#[derive(Debug, Clone)]
struct HlogFieldDefinition {
    name: String,
    scalar_type: HlogScalarType,
    count: usize,
    offset: usize,
}

#[derive(Debug, Clone)]
struct HlogRecordDefinition {
    id: u16,
    name: String,
    rate_hz: Option<u16>,
    payload_size: usize,
    fields: Vec<HlogFieldDefinition>,
}

#[derive(Debug)]
struct HlogSchema {
    records: HashMap<u16, HlogRecordDefinition>,
}

#[derive(Debug)]
struct HlogRecordBuilder {
    id: u16,
    name: Option<String>,
    rate_hz: Option<u16>,
    fields: Vec<(String, HlogScalarType, usize)>,
}

impl HlogRecordBuilder {
    fn finish(self) -> Result<HlogRecordDefinition, String> {
        if self.id <= SCHEMA_RECORD_ID {
            return Err(format!(
                "HLOG data record id {} must be greater than {}",
                self.id, SCHEMA_RECORD_ID
            ));
        }

        let name = self
            .name
            .filter(|name| !name.is_empty())
            .ok_or_else(|| format!("HLOG record {} is missing a name", self.id))?;
        let mut definitions = Vec::with_capacity(self.fields.len());
        let mut field_names = HashSet::new();
        let mut offset = 0usize;

        for (field_name, scalar_type, count) in self.fields {
            if !field_names.insert(field_name.clone()) {
                return Err(format!(
                    "HLOG record {name} contains duplicate field {field_name}"
                ));
            }
            let field_size = scalar_type
                .size()
                .checked_mul(count)
                .ok_or_else(|| format!("HLOG field {name}.{field_name} is too large"))?;
            definitions.push(HlogFieldDefinition {
                name: field_name,
                scalar_type,
                count,
                offset,
            });
            offset = offset
                .checked_add(field_size)
                .ok_or_else(|| format!("HLOG record {name} payload is too large"))?;
        }

        if offset > u16::MAX as usize {
            return Err(format!(
                "HLOG record {name} payload size {offset} exceeds the protocol limit"
            ));
        }

        Ok(HlogRecordDefinition {
            id: self.id,
            name,
            rate_hz: self.rate_hz,
            payload_size: offset,
            fields: definitions,
        })
    }
}

fn parse_field_type(value: &str) -> Result<(HlogScalarType, usize), String> {
    let value = value.trim();
    if let Some(open_index) = value.find('[') {
        if !value.ends_with(']') || open_index == 0 {
            return Err(format!("Invalid HLOG array field type: {value}"));
        }
        let scalar_type = HlogScalarType::parse(value[..open_index].trim())?;
        let count_text = &value[open_index + 1..value.len() - 1];
        let count = count_text
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("Invalid HLOG array length in field type: {value}"))?;
        if count == 0 {
            return Err(format!(
                "HLOG array length must be greater than zero: {value}"
            ));
        }
        Ok((scalar_type, count))
    } else {
        Ok((HlogScalarType::parse(value)?, 1))
    }
}

fn parse_schema_text(text: &str) -> Result<HlogSchema, String> {
    let mut saw_hlog_format = false;
    let mut schema_version = None;
    let mut current_record: Option<HlogRecordBuilder> = None;
    let mut in_fields = false;
    let mut records = HashMap::new();
    let mut record_names = HashSet::new();

    let finish_record = |builder: HlogRecordBuilder,
                         records: &mut HashMap<u16, HlogRecordDefinition>,
                         record_names: &mut HashSet<String>|
     -> Result<(), String> {
        let definition = builder.finish()?;
        if !record_names.insert(definition.name.clone()) {
            return Err(format!(
                "HLOG schema contains duplicate record name {}",
                definition.name
            ));
        }
        let id = definition.id;
        if records.insert(id, definition).is_some() {
            return Err(format!("HLOG schema contains duplicate record id {id}"));
        }
        Ok(())
    };

    for raw_line in text.lines() {
        let line_without_comment = raw_line.split('#').next().unwrap_or("");
        let trimmed_start = line_without_comment.trim_start();
        let indent = line_without_comment
            .len()
            .saturating_sub(trimmed_start.len());
        let line = trimmed_start.trim_end();
        if line.is_empty() {
            continue;
        }

        if indent == 0 {
            if let Some(value) = line.strip_prefix("format:") {
                saw_hlog_format = value.trim() == "hlog";
            } else if let Some(value) = line.strip_prefix("version:") {
                schema_version = Some(
                    value
                        .trim()
                        .parse::<u16>()
                        .map_err(|_| format!("Invalid HLOG schema version: {}", value.trim()))?,
                );
            }
        }

        if indent <= 2 {
            if let Some(value) = line.strip_prefix("- id:") {
                if let Some(builder) = current_record.take() {
                    finish_record(builder, &mut records, &mut record_names)?;
                }
                let id = value
                    .trim()
                    .parse::<u16>()
                    .map_err(|_| format!("Invalid HLOG record id: {}", value.trim()))?;
                current_record = Some(HlogRecordBuilder {
                    id,
                    name: None,
                    rate_hz: None,
                    fields: Vec::new(),
                });
                in_fields = false;
                continue;
            }
        }

        let Some(builder) = current_record.as_mut() else {
            continue;
        };

        if line == "fields:" {
            in_fields = true;
            continue;
        }

        if in_fields && indent > 2 {
            if let Some(field) = line.strip_prefix("- ") {
                let (field_name, field_type) = field
                    .split_once(':')
                    .ok_or_else(|| format!("Invalid HLOG field definition: {line}"))?;
                let field_name = field_name.trim();
                if field_name.is_empty() {
                    return Err("HLOG field name cannot be empty".into());
                }
                let (scalar_type, count) = parse_field_type(field_type)?;
                builder
                    .fields
                    .push((field_name.to_string(), scalar_type, count));
            }
            continue;
        }

        if let Some(value) = line.strip_prefix("name:") {
            builder.name = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("rate_hz:") {
            builder.rate_hz = Some(
                value
                    .trim()
                    .parse::<u16>()
                    .map_err(|_| format!("Invalid HLOG rate_hz: {}", value.trim()))?,
            );
        }
    }

    if let Some(builder) = current_record.take() {
        finish_record(builder, &mut records, &mut record_names)?;
    }

    if !saw_hlog_format {
        return Err("Schema format must be hlog".into());
    }
    if schema_version != Some(HLOG_FORMAT_VERSION) {
        return Err(format!(
            "Unsupported HLOG schema version: {}",
            schema_version
                .map(|version| version.to_string())
                .unwrap_or_else(|| "missing".into())
        ));
    }
    if records.is_empty() {
        return Err("HLOG schema contains no data records".into());
    }

    Ok(HlogSchema { records })
}

enum HlogState {
    ReadingHeader,
    Records,
    Failed(String),
}

struct DecodedHlogRecord {
    name: String,
    values: Vec<(String, f64)>,
}

pub struct HlogAdapter {
    state: HlogState,
    buf: Vec<u8>,
    buf_file_offset: u64,
    source_path: Option<PathBuf>,
    schema: Option<HlogSchema>,
    schema_record_seen: bool,
    warned_records_without_schema: HashSet<u16>,
    known_channels: HashSet<String>,
    record_channel_keys: HashMap<u16, Vec<String>>,
    // Small compatibility preview for session events and .ugs archives.
    sample_buffers: HashMap<String, Vec<HlogSamplePoint>>,
    record_sample_strides: HashMap<u16, u64>,
    record_counts: HashMap<u16, u64>,
    latest_messages: HashMap<u16, DecodedMessage>,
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
                self.schema = Some(schema);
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
            self.parse_schema_record(&payload, time_us)
        } else if let Some(decoded_result) = self
            .schema
            .as_ref()
            .and_then(|schema| schema.records.get(&record_id))
            .map(|definition| decode_record(definition, &self.buf[payload_start..payload_end]))
        {
            self.note_file_record(time_us, record_file_offset);
            match decoded_result {
                Ok(decoded) => self.record_data(record_id, time_us, decoded),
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
        decoded: DecodedHlogRecord,
    ) -> ProtocolOutput {
        let timestamp_ms = time_us / 1000;
        let message_key = format!("hlog.{}", decoded.name);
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
            record_id,
            DecodedMessage {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                message_key: message_key.clone(),
                message_name: message_key,
                timestamp_ms,
                fields,
                meta: None,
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

    fn note_file_record(&mut self, timestamp_us: u64, file_offset: u64) {
        if self
            .last_file_timestamp_us
            .is_some_and(|previous| timestamp_us < previous)
        {
            self.file_timestamps_monotonic = false;
        }
        self.last_file_timestamp_us = Some(timestamp_us);
        if self.file_data_record_count % HLOG_FILE_INDEX_STRIDE == 0 {
            self.file_index.push(HlogFileIndexEntry {
                timestamp_us,
                file_offset,
            });
        }
        self.file_data_record_count = self.file_data_record_count.saturating_add(1);
    }

    fn finalize_plot_index(&mut self) {
        if self.plot_index_ready {
            return;
        }
        for series in self.plot_series.values_mut() {
            series.finalize();
        }
        self.plot_index_ready = true;
    }

    fn file_offset_for_time(&self, start_time_us: u64) -> u64 {
        if !self.file_timestamps_monotonic || self.file_index.is_empty() {
            return FILE_HEADER_SIZE as u64;
        }

        let mut low = 0usize;
        let mut high = self.file_index.len();
        while low < high {
            let mid = (low + high) / 2;
            if self.file_index[mid].timestamp_us <= start_time_us {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        if low == 0 {
            FILE_HEADER_SIZE as u64
        } else {
            self.file_index[low - 1].file_offset
        }
    }

    fn read_exact_plot_points(
        &self,
        channel_keys: &HashSet<String>,
        start_time_us: u64,
        end_time_us: u64,
    ) -> Result<HashMap<String, Vec<SessionPlotPoint>>, String> {
        let source_path = self
            .source_path
            .as_ref()
            .ok_or_else(|| "HLOG source path is unavailable for an exact plot query".to_string())?;
        let schema = self
            .schema
            .as_ref()
            .ok_or_else(|| "HLOG schema is unavailable for an exact plot query".to_string())?;
        let selected_record_ids = schema
            .records
            .iter()
            .filter_map(|(record_id, definition)| {
                let prefix = format!("hlog.{}.", definition.name);
                channel_keys
                    .iter()
                    .any(|channel_key| channel_key.starts_with(&prefix))
                    .then_some(*record_id)
            })
            .collect::<HashSet<_>>();

        let file = File::open(source_path).map_err(|error| {
            format!(
                "Failed to reopen HLOG source {}: {error}",
                source_path.display()
            )
        })?;
        let mut reader = BufReader::new(file);
        reader
            .seek(SeekFrom::Start(self.file_offset_for_time(start_time_us)))
            .map_err(|error| format!("Failed to seek HLOG source: {error}"))?;

        let mut output = channel_keys
            .iter()
            .map(|channel_key| (channel_key.clone(), Vec::new()))
            .collect::<HashMap<_, _>>();
        let mut header = [0u8; RECORD_HEADER_SIZE];

        loop {
            match reader.read_exact(&mut header) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::UnexpectedEof => break,
                Err(error) => return Err(format!("Failed to read HLOG record header: {error}")),
            }

            let record_id = u16::from_le_bytes([header[0], header[1]]);
            let payload_length = u16::from_le_bytes([header[2], header[3]]) as usize;
            let timestamp_us = u64::from_le_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]);

            if self.file_timestamps_monotonic && timestamp_us > end_time_us {
                break;
            }

            if !selected_record_ids.contains(&record_id)
                || timestamp_us < start_time_us
                || timestamp_us > end_time_us
            {
                reader
                    .seek(SeekFrom::Current(payload_length as i64))
                    .map_err(|error| format!("Failed to skip HLOG record payload: {error}"))?;
                continue;
            }

            let mut payload = vec![0u8; payload_length];
            reader
                .read_exact(&mut payload)
                .map_err(|error| format!("Failed to read HLOG record payload: {error}"))?;
            let Some(definition) = schema.records.get(&record_id) else {
                continue;
            };
            let Ok(decoded) = decode_record(definition, &payload) else {
                continue;
            };
            let message_key = format!("hlog.{}", decoded.name);
            for (local_key, value) in decoded.values {
                if !value.is_finite() {
                    continue;
                }
                let channel_key = format!("{message_key}.{local_key}");
                if let Some(points) = output.get_mut(&channel_key) {
                    points.push(SessionPlotPoint {
                        timestamp_us,
                        value,
                    });
                }
            }
        }

        Ok(output)
    }

    fn query_indexed_plot_data(
        &self,
        request: &SessionPlotQueryRequest,
    ) -> Result<SessionPlotQueryResponse, String> {
        if !self.plot_index_ready {
            return Err("HLOG plot index is not ready".into());
        }
        if !self.file_timestamps_monotonic {
            return Err(
                "Indexed plotting requires monotonically increasing HLOG timestamps".into(),
            );
        }
        if request.channel_keys.is_empty() {
            return Err("Plot query must contain at least one channel".into());
        }
        if request.channel_keys.len() > MAX_PLOT_QUERY_CHANNELS {
            return Err(format!(
                "Plot query contains {} channels; maximum is {}",
                request.channel_keys.len(),
                MAX_PLOT_QUERY_CHANNELS
            ));
        }
        if request
            .start_time_us
            .zip(request.end_time_us)
            .is_some_and(|(start, end)| start > end)
        {
            return Err("Plot query start time is after end time".into());
        }

        let mut unique_keys = Vec::with_capacity(request.channel_keys.len());
        let mut seen = HashSet::new();
        for channel_key in &request.channel_keys {
            if seen.insert(channel_key.clone()) {
                unique_keys.push(channel_key.clone());
            }
        }
        let missing = unique_keys
            .iter()
            .filter(|channel_key| !self.plot_series.contains_key(*channel_key))
            .cloned()
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            return Err(format!(
                "Unknown HLOG plot channels: {}",
                missing.join(", ")
            ));
        }

        let full_start_time_us = unique_keys
            .iter()
            .filter_map(|channel_key| self.plot_series[channel_key].first_time_us)
            .min()
            .unwrap_or(0);
        let full_end_time_us = unique_keys
            .iter()
            .filter_map(|channel_key| self.plot_series[channel_key].last_time_us)
            .max()
            .unwrap_or(full_start_time_us);
        let requested_start_time_us = request
            .start_time_us
            .unwrap_or(full_start_time_us)
            .max(full_start_time_us);
        let requested_end_time_us = request
            .end_time_us
            .unwrap_or(full_end_time_us)
            .min(full_end_time_us);
        if requested_start_time_us > requested_end_time_us {
            return Err("Plot query range does not overlap the HLOG source".into());
        }

        let target_points = request
            .target_points_per_series
            .clamp(MIN_PLOT_QUERY_POINTS, MAX_PLOT_QUERY_POINTS);
        let exact_keys = unique_keys
            .iter()
            .filter(|channel_key| {
                self.plot_series[*channel_key]
                    .estimated_visible_count(requested_start_time_us, requested_end_time_us)
                    <= target_points.max(MAX_EXACT_PLOT_POINTS_PER_SERIES) as u64
            })
            .cloned()
            .collect::<HashSet<_>>();
        let exact_points = if exact_keys.is_empty() {
            HashMap::new()
        } else {
            self.read_exact_plot_points(
                &exact_keys,
                requested_start_time_us,
                requested_end_time_us,
            )?
        };

        let series = unique_keys
            .into_iter()
            .map(|channel_key| {
                let index = &self.plot_series[&channel_key];
                let estimated_visible =
                    index.estimated_visible_count(requested_start_time_us, requested_end_time_us);
                let exact = exact_keys.contains(&channel_key);
                let points = if exact {
                    exact_points.get(&channel_key).cloned().unwrap_or_default()
                } else {
                    index.summarized_points(
                        requested_start_time_us,
                        requested_end_time_us,
                        target_points,
                    )
                };
                let visible_sample_count = if exact {
                    points.len() as u64
                } else {
                    estimated_visible
                };
                SessionPlotSeries {
                    channel_key,
                    total_sample_count: index.total_sample_count,
                    visible_sample_count,
                    returned_sample_count: points.len(),
                    exact,
                    points,
                }
            })
            .collect();

        Ok(SessionPlotQueryResponse {
            full_start_time_us,
            full_end_time_us,
            requested_start_time_us,
            requested_end_time_us,
            series,
        })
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
            .iter()
            .map(|(record_id, message)| {
                let mut message = message.clone();
                let record_count = self.record_counts.get(record_id).copied().unwrap_or(0);
                let sample_stride = self
                    .record_sample_strides
                    .get(record_id)
                    .copied()
                    .unwrap_or(1);
                let rate_hz = self
                    .schema
                    .as_ref()
                    .and_then(|schema| schema.records.get(record_id))
                    .and_then(|definition| definition.rate_hz);
                message.meta = Some(serde_json::json!({
                    "hlogRecordCount": record_count,
                    "recordId": record_id,
                    "rateHz": rate_hz,
                    "sampleStride": sample_stride,
                    "samplesPerChannel": self.retained_samples_for_record(*record_id),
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

    fn set_source_path(&mut self, path: PathBuf) {
        self.source_path = Some(path);
    }
}

fn decode_record(
    definition: &HlogRecordDefinition,
    payload: &[u8],
) -> Result<DecodedHlogRecord, String> {
    if payload.len() != definition.payload_size {
        return Err(format!(
            "{} payload length is {} bytes; schema expects {}",
            definition.name,
            payload.len(),
            definition.payload_size
        ));
    }

    let value_count = definition.fields.iter().map(|field| field.count).sum();
    let mut values = Vec::with_capacity(value_count);
    for field in &definition.fields {
        let scalar_size = field.scalar_type.size();
        for index in 0..field.count {
            let offset = field.offset + index * scalar_size;
            let value = read_scalar(payload, offset, field.scalar_type)?;
            let local_key = if field.count == 1 {
                field.name.clone()
            } else {
                format!("{}.{}", field.name, index + 1)
            };
            values.push((local_key, value));
        }
    }

    Ok(DecodedHlogRecord {
        name: definition.name.clone(),
        values,
    })
}

fn read_scalar(buf: &[u8], offset: usize, scalar_type: HlogScalarType) -> Result<f64, String> {
    let end = offset
        .checked_add(scalar_type.size())
        .ok_or_else(|| format!("HLOG field offset overflow at {offset}"))?;
    let bytes = buf
        .get(offset..end)
        .ok_or_else(|| format!("Unexpected end of HLOG payload at offset {offset}"))?;

    let value = match scalar_type {
        HlogScalarType::Float => {
            f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        HlogScalarType::Uint8 => bytes[0] as f64,
        HlogScalarType::Uint16 => u16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        HlogScalarType::Uint32 => {
            u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
        HlogScalarType::Int8 => (bytes[0] as i8) as f64,
        HlogScalarType::Int16 => i16::from_le_bytes([bytes[0], bytes[1]]) as f64,
        HlogScalarType::Int32 => {
            i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as f64
        }
    };
    Ok(value)
}

fn merge_hlog_output(target: &mut ProtocolOutput, source: ProtocolOutput) {
    target.decoded_messages.extend(source.decoded_messages);
    target.new_channels.extend(source.new_channels);
    target.channel_samples.extend(source.channel_samples);
    target.logs.extend(source.logs);
}

#[cfg(test)]
mod tests {
    use super::*;

    const LATEST_SCHEMA: &str = concat!(
        "format: hlog\n",
        "version: 2\n",
        "time: uint64_us\n",
        "record_header: uint16:id,uint16:length,uint32:flags,uint64:time_us\n",
        "records:\n",
        "  - id: 10\n",
        "    name: imu\n",
        "    rate_hz: 100\n",
        "    fields:\n",
        "      - acc: float[3]\n",
        "      - gyro: float[3]\n",
        "  - id: 11\n",
        "    name: state\n",
        "    rate_hz: 50\n",
        "    fields:\n",
        "      - pos: float[3]\n",
        "      - vel: float[3]\n",
        "      - acc: float[3]\n",
        "      - quat: float[4]\n",
        "      - euler: float[3]\n",
        "      - angular_vel: float[3]\n",
        "  - id: 12\n",
        "    name: control_target\n",
        "    rate_hz: 50\n",
        "    fields:\n",
        "      - desired_pos: float[3]\n",
        "      - desired_vel: float[3]\n",
        "      - desired_acc: float[3]\n",
        "      - desired_quat: float[4]\n",
        "      - desired_euler: float[3]\n",
        "      - desired_angular_vel: float[3]\n",
        "      - desired_thrust: float[3]\n",
        "      - desired_torque: float[3]\n",
        "  - id: 13\n",
        "    name: actuator\n",
        "    rate_hz: 50\n",
        "    fields:\n",
        "      - motors: float[4]\n",
        "      - servos: float[3]\n",
        "      - servo_angles: float[3]\n",
        "  - id: 14\n",
        "    name: rc\n",
        "    rate_hz: 20\n",
        "    fields:\n",
        "      - input: float[16]\n",
        "      - mode: uint8\n",
        "      - actuate_mode: uint8\n",
        "      - trajectory: uint8\n",
        "      - arm: uint8\n",
        "      - kill: uint8\n",
        "      - signal_lost: uint8\n",
        "      - link_quality: uint8\n",
    );

    fn make_header(version: u16, header_size: u16, record_header_size: u16) -> Vec<u8> {
        let mut header = vec![0u8; FILE_HEADER_SIZE];
        header[0..4].copy_from_slice(HLOG_MAGIC);
        header[4..6].copy_from_slice(&version.to_le_bytes());
        header[6..8].copy_from_slice(&header_size.to_le_bytes());
        header[8..16].copy_from_slice(&42u64.to_le_bytes());
        header[16..18].copy_from_slice(&record_header_size.to_le_bytes());
        header
    }

    fn make_valid_header() -> Vec<u8> {
        make_header(
            HLOG_FORMAT_VERSION,
            FILE_HEADER_SIZE as u16,
            RECORD_HEADER_SIZE as u16,
        )
    }

    fn make_record(id: u16, time_us: u64, payload: &[u8]) -> Vec<u8> {
        let mut record = Vec::with_capacity(RECORD_HEADER_SIZE + payload.len());
        record.extend_from_slice(&id.to_le_bytes());
        record.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        record.extend_from_slice(&0u32.to_le_bytes());
        record.extend_from_slice(&time_us.to_le_bytes());
        record.extend_from_slice(payload);
        record
    }

    fn make_schema_record(schema: &str) -> Vec<u8> {
        let mut payload = schema.as_bytes().to_vec();
        payload.push(0);
        make_record(SCHEMA_RECORD_ID, 0, &payload)
    }

    fn latest_schema_file() -> Vec<u8> {
        let mut data = make_valid_header();
        data.extend_from_slice(&make_schema_record(LATEST_SCHEMA));
        data
    }

    fn number_field(message: &DecodedMessage, key: &str) -> Option<f64> {
        message.fields.iter().find_map(|field| match field {
            DecodedField::Number {
                key: field_key,
                value,
                ..
            } if field_key == key => Some(*value),
            _ => None,
        })
    }

    #[test]
    fn rejects_invalid_file_headers() {
        let cases = [
            (b"NOPE".as_slice(), HLOG_FORMAT_VERSION, 32, 16, "magic"),
            (b"HLOG".as_slice(), 1, 32, 16, "version"),
            (b"HLOG".as_slice(), 2, 24, 16, "header_size"),
            (b"HLOG".as_slice(), 2, 32, 8, "record_header_size"),
        ];

        for (magic, version, header_size, record_header_size, expected) in cases {
            let mut adapter = HlogAdapter::new();
            let mut header = make_header(version, header_size, record_header_size);
            header[0..4].copy_from_slice(magic);
            let output = adapter.on_rx(&header, 0);
            assert!(output
                .logs
                .iter()
                .any(|entry| entry.message.contains(expected)));
        }
    }

    #[test]
    fn parses_v2_schema_driven_record_with_microsecond_timestamp() {
        let mut data = latest_schema_file();
        let mut imu_payload = vec![0u8; 24];
        imu_payload[0..4].copy_from_slice(&1.25f32.to_le_bytes());
        imu_payload[20..24].copy_from_slice(&(-2.5f32).to_le_bytes());
        data.extend_from_slice(&make_record(10, 1_234_567, &imu_payload));

        let mut adapter = HlogAdapter::new();
        let split = 37;
        let first = adapter.on_rx(&data[..split], 0);
        assert!(first.decoded_messages.is_empty());
        let second = adapter.on_rx(&data[split..], 0);
        assert!(second
            .decoded_messages
            .iter()
            .any(|message| message.message_key == "hlog.schema"));
        assert!(second
            .new_channels
            .iter()
            .any(|channel| channel.channel_key == "hlog.imu.acc.1"));

        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
        let imu = close
            .output
            .decoded_messages
            .iter()
            .find(|message| message.message_key == "hlog.imu")
            .expect("latest IMU record should be emitted at EOF");
        assert_eq!(imu.timestamp_ms, 1_234);
        assert_eq!(number_field(imu, "hlog.imu.acc.1"), Some(1.25));
        assert_eq!(number_field(imu, "hlog.imu.gyro.3"), Some(-2.5));
        assert!(close.output.channel_samples.iter().any(|sample| {
            sample.channel_key == "hlog.imu.acc.1"
                && sample.timestamp_ms == 1_234
                && (sample.value - 1.25).abs() < f64::EPSILON
        }));
    }

    #[test]
    fn parses_every_supported_scalar_type_from_schema() {
        let schema = concat!(
            "format: hlog\n",
            "version: 2\n",
            "time: uint64_us\n",
            "records:\n",
            "  - id: 42\n",
            "    name: scalars\n",
            "    rate_hz: 1\n",
            "    fields:\n",
            "      - f: float\n",
            "      - u8: uint8\n",
            "      - u16: uint16\n",
            "      - u32: uint32\n",
            "      - i8: int8\n",
            "      - i16: int16\n",
            "      - i32: int32\n",
            "      - array: int16[2]\n",
        );
        let mut payload = Vec::new();
        payload.extend_from_slice(&1.5f32.to_le_bytes());
        payload.push(250);
        payload.extend_from_slice(&60_000u16.to_le_bytes());
        payload.extend_from_slice(&4_000_000_000u32.to_le_bytes());
        payload.push((-100i8) as u8);
        payload.extend_from_slice(&(-30_000i16).to_le_bytes());
        payload.extend_from_slice(&(-2_000_000_000i32).to_le_bytes());
        payload.extend_from_slice(&(-7i16).to_le_bytes());
        payload.extend_from_slice(&8i16.to_le_bytes());

        let mut data = make_valid_header();
        data.extend_from_slice(&make_schema_record(schema));
        data.extend_from_slice(&make_record(42, 8_000, &payload));

        let mut adapter = HlogAdapter::new();
        adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();
        let message = close
            .output
            .decoded_messages
            .iter()
            .find(|message| message.message_key == "hlog.scalars")
            .unwrap();
        assert_eq!(number_field(message, "hlog.scalars.f"), Some(1.5));
        assert_eq!(number_field(message, "hlog.scalars.u8"), Some(250.0));
        assert_eq!(number_field(message, "hlog.scalars.u16"), Some(60_000.0));
        assert_eq!(
            number_field(message, "hlog.scalars.u32"),
            Some(4_000_000_000.0)
        );
        assert_eq!(number_field(message, "hlog.scalars.i8"), Some(-100.0));
        assert_eq!(number_field(message, "hlog.scalars.i16"), Some(-30_000.0));
        assert_eq!(
            number_field(message, "hlog.scalars.i32"),
            Some(-2_000_000_000.0)
        );
        assert_eq!(number_field(message, "hlog.scalars.array.1"), Some(-7.0));
        assert_eq!(number_field(message, "hlog.scalars.array.2"), Some(8.0));
    }

    #[test]
    fn latest_schema_defines_all_current_record_layouts() {
        let schema = parse_schema_text(LATEST_SCHEMA).unwrap();
        let expected = [
            (10, "imu", 24),
            (11, "state", 76),
            (12, "control_target", 100),
            (13, "actuator", 40),
            (14, "rc", 71),
        ];
        for (id, name, payload_size) in expected {
            let definition = schema.records.get(&id).unwrap();
            assert_eq!(definition.name, name);
            assert_eq!(definition.payload_size, payload_size);
        }
    }

    #[test]
    fn skips_unknown_record_and_continues_with_known_record() {
        let mut data = latest_schema_file();
        data.extend_from_slice(&make_record(99, 100, &[1, 2, 3]));
        data.extend_from_slice(&make_record(10, 200, &[0; 24]));

        let mut adapter = HlogAdapter::new();
        let output = adapter.on_rx(&data, 0);
        assert!(output.logs.is_empty());
        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
        assert!(close
            .output
            .decoded_messages
            .iter()
            .any(|message| message.message_key == "hlog.imu"));
    }

    #[test]
    fn bad_known_record_length_is_skipped_without_losing_following_records() {
        let mut data = latest_schema_file();
        data.extend_from_slice(&make_record(10, 100, &[0; 20]));
        data.extend_from_slice(&make_record(13, 200, &[0; 40]));

        let mut adapter = HlogAdapter::new();
        let output = adapter.on_rx(&data, 0);
        assert!(output
            .logs
            .iter()
            .any(|entry| entry.message.contains("schema expects 24")));
        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Partial);
        assert!(close
            .output
            .decoded_messages
            .iter()
            .any(|message| message.message_key == "hlog.actuator"));
    }

    #[test]
    fn truncated_final_record_is_ignored_and_reported_partial() {
        let mut data = latest_schema_file();
        data.extend_from_slice(&make_record(10, 100, &[0; 24]));
        let truncated = make_record(11, 200, &[0; 76]);
        data.extend_from_slice(&truncated[..truncated.len() - 9]);

        let mut adapter = HlogAdapter::new();
        adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Partial);
        assert!(close
            .output
            .decoded_messages
            .iter()
            .any(|message| message.message_key == "hlog.imu"));
        assert!(!close
            .output
            .decoded_messages
            .iter()
            .any(|message| message.message_key == "hlog.state"));
        assert!(close
            .output
            .logs
            .iter()
            .any(|entry| entry.message.contains("trailing record ignored")));
    }

    #[test]
    fn drains_more_than_one_record_batch() {
        let mut data = latest_schema_file();
        for time_us in 0..(MAX_RECORDS_PER_ON_RX as u64 + 5) {
            data.extend_from_slice(&make_record(10, time_us * 1000, &[0; 24]));
        }

        let mut adapter = HlogAdapter::new();
        adapter.on_rx(&data, 0);
        assert!(adapter.has_pending_input());
        let close = adapter.on_input_closed().unwrap();
        let message = close
            .output
            .decoded_messages
            .iter()
            .find(|message| message.message_key == "hlog.imu")
            .unwrap();
        assert_eq!(
            message.meta.as_ref().unwrap()["hlogRecordCount"],
            serde_json::json!(MAX_RECORDS_PER_ON_RX as u64 + 5)
        );
    }

    #[test]
    fn independently_decimates_high_rate_record_samples() {
        let mut data = latest_schema_file();
        for time_us in 0..(MAX_HLOG_SAMPLES_PER_CHANNEL as u64 + 3) {
            data.extend_from_slice(&make_record(10, time_us * 1000, &[0; 24]));
        }
        data.extend_from_slice(&make_record(14, 9_000_000, &[0; 71]));

        let mut adapter = HlogAdapter::new();
        for chunk in data.chunks(65536) {
            adapter.on_rx(chunk, 0);
            while adapter.has_pending_input() {
                adapter.on_rx(&[], 0);
            }
        }
        let close = adapter.on_input_closed().unwrap();
        let imu_samples = close
            .output
            .channel_samples
            .iter()
            .filter(|sample| sample.channel_key == "hlog.imu.acc.1")
            .count();
        let rc_samples = close
            .output
            .channel_samples
            .iter()
            .filter(|sample| sample.channel_key == "hlog.rc.input.1")
            .count();
        assert!(imu_samples <= MAX_HLOG_SAMPLES_PER_CHANNEL);
        assert!(imu_samples > MAX_HLOG_SAMPLES_PER_CHANNEL / 2);
        assert_eq!(rc_samples, 1);
        assert!(adapter.record_sample_strides[&10] > 1);
        assert_eq!(adapter.record_sample_strides[&14], 1);
    }

    fn indexed_test_file(record_count: usize, interval_us: u64) -> Vec<u8> {
        let mut data = latest_schema_file();
        for index in 0..record_count {
            let mut payload = [0u8; 24];
            let value = if index % 2 == 0 { -100.0f32 } else { 100.0f32 };
            payload[0..4].copy_from_slice(&value.to_le_bytes());
            data.extend_from_slice(&make_record(
                10,
                1_000_000 + index as u64 * interval_us,
                &payload,
            ));
        }
        data
    }

    fn parse_indexed_test_file(data: &[u8], name: &str) -> (HlogAdapter, PathBuf) {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "uav-gcs-{name}-{}-{unique}.hlog",
            std::process::id()
        ));
        std::fs::write(&path, data).unwrap();

        let mut adapter = HlogAdapter::new();
        adapter.set_source_path(path.clone());
        for chunk in data.chunks(65536) {
            adapter.on_rx(chunk, 0);
            while adapter.has_pending_input() {
                adapter.on_rx(&[], 0);
            }
        }
        adapter.on_input_closed().unwrap();
        (adapter, path)
    }

    fn plot_query(
        channel_key: &str,
        start_time_us: Option<u64>,
        end_time_us: Option<u64>,
        target_points_per_series: usize,
    ) -> SessionPlotQueryRequest {
        SessionPlotQueryRequest {
            session_id: "hlog-test".into(),
            channel_keys: vec![channel_key.into()],
            start_time_us,
            end_time_us,
            target_points_per_series,
        }
    }

    #[test]
    fn indexed_full_range_query_uses_bounded_min_max_summaries() {
        let data = indexed_test_file(60_000, 625);
        let (adapter, path) = parse_indexed_test_file(&data, "summary-query");
        let response = adapter
            .query_plot_data(&plot_query("hlog.imu.acc.1", None, None, 100))
            .unwrap();
        let series = &response.series[0];

        assert_eq!(series.total_sample_count, 60_000);
        assert!(!series.exact);
        assert!(series.returned_sample_count <= 100);
        assert!(series.points.iter().any(|point| point.value == -100.0));
        assert!(series.points.iter().any(|point| point.value == 100.0));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn indexed_zoom_query_reads_every_microsecond_sample_from_source() {
        let interval_us = 625;
        let data = indexed_test_file(1_000, interval_us);
        let (adapter, path) = parse_indexed_test_file(&data, "exact-query");
        let start_time_us = 1_000_000 + 100 * interval_us;
        let end_time_us = 1_000_000 + 109 * interval_us;
        let response = adapter
            .query_plot_data(&plot_query(
                "hlog.imu.acc.1",
                Some(start_time_us),
                Some(end_time_us),
                1_000,
            ))
            .unwrap();
        let series = &response.series[0];

        assert!(series.exact);
        assert_eq!(series.visible_sample_count, 10);
        assert_eq!(series.returned_sample_count, 10);
        assert_eq!(series.points[0].timestamp_us, start_time_us);
        assert_eq!(
            series.points[1].timestamp_us - series.points[0].timestamp_us,
            interval_us
        );
        assert_eq!(series.points[9].timestamp_us, end_time_us);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn empty_and_short_files_return_errors() {
        let mut empty = HlogAdapter::new();
        assert!(empty.on_input_closed().is_err());

        let mut short = HlogAdapter::new();
        short.on_rx(&[0; 16], 0);
        assert!(short.on_input_closed().is_err());
    }
}
