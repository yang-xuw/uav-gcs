mod messages;
use super::message_history::MessageHistoryIndex;
use messages::decode_topic;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use serde::Deserialize;

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
};

const MAGIC: &[u8; 4] = b"HLG\0";
const HEADER_SIZE: usize = 28;
const MAX_SCHEMA_SIZE: usize = 65_536;
const MAX_PAYLOAD_SIZE: usize = 4_088;
const MAX_RECORDS_PER_RX: usize = 400;

#[derive(Deserialize)]
struct Schema {
    format: String,
    version: u32,
    time_base: String,
    records: Vec<RecordDef>,
    types: Vec<TypeDef>,
}

#[derive(Deserialize)]
struct RecordDef {
    id: u16,
    topic: String,
    #[serde(rename = "type")]
    type_name: String,
    mode: String,
    rate_hz: Option<u32>,
}

#[derive(Deserialize)]
struct TypeDef {
    name: String,
    fields: Vec<FieldDef>,
}

#[derive(Deserialize)]
struct FieldDef {
    name: String,
    #[serde(rename = "type")]
    type_name: String,
    array_length: Option<usize>,
    #[serde(default)]
    comment: String,
}

struct ValidSchema {
    records: HashMap<u16, RecordDef>,
    types: HashMap<String, TypeDef>,
    payload_sizes: HashMap<u16, usize>,
}

#[derive(Clone, Copy)]
enum Scalar {
    Bool,
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    F32,
    F64,
}

impl Scalar {
    fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "bool" => Self::Bool,
            "int8" => Self::I8,
            "uint8" => Self::U8,
            "int16" => Self::I16,
            "uint16" => Self::U16,
            "int32" => Self::I32,
            "uint32" => Self::U32,
            "int64" => Self::I64,
            "uint64" => Self::U64,
            "float32" => Self::F32,
            "float64" => Self::F64,
            _ => return None,
        })
    }

    fn width(self) -> usize {
        match self {
            Self::Bool | Self::I8 | Self::U8 => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 | Self::F32 => 4,
            Self::I64 | Self::U64 | Self::F64 => 8,
        }
    }
}

fn type_size(
    name: &str,
    types: &HashMap<String, TypeDef>,
    visiting: &mut HashSet<String>,
) -> Result<usize, String> {
    if let Some(scalar) = Scalar::from_name(name) {
        return Ok(scalar.width());
    }
    let definition = types
        .get(name)
        .ok_or_else(|| format!("HLG schema refers to unknown type {name}"))?;
    if !visiting.insert(name.to_owned()) {
        return Err(format!("HLG schema has a recursive type: {name}"));
    }
    let mut size = 0usize;
    let mut names = HashSet::new();
    for field in &definition.fields {
        if field.name.is_empty() || !names.insert(&field.name) {
            return Err(format!(
                "HLG type {name} has an empty or duplicate field name"
            ));
        }
        let count = field.array_length.unwrap_or(1);
        if count == 0 {
            return Err(format!(
                "HLG field {name}.{} has a zero array length",
                field.name
            ));
        }
        size = size
            .checked_add(
                type_size(&field.type_name, types, visiting)?
                    .checked_mul(count)
                    .ok_or("HLG field size overflow")?,
            )
            .ok_or("HLG type size overflow")?;
        if size > MAX_PAYLOAD_SIZE {
            return Err(format!("HLG type {name} exceeds the payload limit"));
        }
    }
    visiting.remove(name);
    Ok(size)
}

impl ValidSchema {
    fn parse(bytes: &[u8]) -> Result<Self, String> {
        let schema: Schema = serde_json::from_slice(bytes)
            .map_err(|error| format!("Invalid HLG schema JSON: {error}"))?;
        if schema.format != "hlg" || schema.version != 1 || schema.time_base != "boot_us" {
            return Err("Unsupported HLG schema format, version, or time base".into());
        }
        let mut types = HashMap::new();
        for definition in schema.types {
            if definition.name.is_empty()
                || types.insert(definition.name.clone(), definition).is_some()
            {
                return Err("HLG schema has an empty or duplicate type name".into());
            }
        }
        // Validate even types that no topic currently references.
        for name in types.keys() {
            type_size(name, &types, &mut HashSet::new())?;
        }
        let mut records = HashMap::new();
        let mut payload_sizes = HashMap::new();
        let mut topics = HashSet::new();
        for record in schema.records {
            if record.id == 0 || record.id > 65_532 || record.topic.is_empty() {
                return Err("HLG schema has an invalid topic record".into());
            }
            if !topics.insert(record.topic.clone()) {
                return Err("HLG schema has a duplicate topic name".into());
            }
            if record.mode != "all" && record.mode != "sample" {
                return Err(format!("HLG topic {} has an invalid mode", record.topic));
            }
            if record.mode == "sample" && record.rate_hz.unwrap_or(0) == 0 {
                return Err(format!(
                    "HLG sample topic {} has no positive rate_hz",
                    record.topic
                ));
            }
            let size = type_size(&record.type_name, &types, &mut HashSet::new())?;
            let id = record.id;
            if records.insert(id, record).is_some() {
                return Err("HLG schema has a duplicate record ID".into());
            }
            payload_sizes.insert(id, size);
        }
        Ok(Self {
            records,
            types,
            payload_sizes,
        })
    }
}

enum State {
    Header,
    Schema { size: usize, crc: u32 },
    Records,
    Ended,
    Failed(String),
}

struct Snapshot {
    expected: usize,
    timestamp_us: u64,
    parameters: Vec<(DecodedMessage, u64)>,
}

pub struct HlgAdapter {
    state: State,
    buf: Vec<u8>,
    schema: Option<ValidSchema>,
    start_boot_us: u64,
    buf_file_offset: u64,
    history: MessageHistoryIndex,
    known_channels: HashSet<String>,
    snapshot: Option<Snapshot>,
    partial: bool,
}

impl HlgAdapter {
    pub fn new() -> Self {
        Self {
            state: State::Header,
            buf: Vec::new(),
            schema: None,
            start_boot_us: 0,
            buf_file_offset: 0,
            history: MessageHistoryIndex::default(),
            known_channels: HashSet::new(),
            snapshot: None,
            partial: false,
        }
    }

    fn log(output: &mut ProtocolOutput, level: LogLevel, message: String) {
        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: 0,
            level,
            message,
        });
    }

    fn fail(&mut self, output: &mut ProtocolOutput, message: String) {
        Self::log(output, LogLevel::Error, message.clone());
        self.state = State::Failed(message);
        self.buf.clear();
    }

    fn read_header(&mut self) -> Result<(usize, u32), String> {
        let bytes = &self.buf[..HEADER_SIZE];
        if &bytes[..4] != MAGIC {
            return Err("Invalid HLG magic bytes".into());
        }
        if le_u16(&bytes[4..6]) != 1 || le_u16(&bytes[6..8]) != HEADER_SIZE as u16 {
            return Err("Unsupported HLG version or header size".into());
        }
        if crc32(&bytes[..24]) != le_u32(&bytes[24..28]) {
            return Err("HLG header CRC mismatch".into());
        }
        let size = le_u32(&bytes[16..20]) as usize;
        if size == 0 || size > MAX_SCHEMA_SIZE {
            return Err(format!("Invalid HLG schema size: {size}"));
        }
        self.start_boot_us = le_u64(&bytes[8..16]);
        Ok((size, le_u32(&bytes[20..24])))
    }

    fn parse_record(&mut self, record: &[u8], file_offset: u64, output: &mut ProtocolOutput) {
        let id = le_u16(&record[..2]);
        let length = le_u16(&record[2..4]) as usize;
        if crc32(&record[..4 + length]) != le_u32(&record[4 + length..]) {
            self.partial = true;
            self.snapshot = None;
            Self::log(
                output,
                LogLevel::Warn,
                format!("HLG record {id} CRC mismatch; record skipped"),
            );
            return;
        }
        let payload = &record[4..4 + length];
        let first_message = output.decoded_messages.len();
        let result = match id {
            0 => {
                if self.snapshot.take().is_some() {
                    self.partial = true;
                    Self::log(
                        output,
                        LogLevel::Warn,
                        "HLG parameter snapshot was interrupted".into(),
                    );
                }
                self.parse_loss(payload, output)
            }
            65_534 => self.parse_snapshot_header(payload, output),
            65_533 => self.parse_parameter(payload, file_offset, output),
            65_535 => {
                if !payload.is_empty() {
                    Err("HLG end record has a payload".into())
                } else {
                    if self.snapshot.take().is_some() {
                        self.partial = true;
                        Self::log(
                            output,
                            LogLevel::Warn,
                            "HLG file ends with an incomplete parameter snapshot".into(),
                        );
                    }
                    self.state = State::Ended;
                    Ok(())
                }
            }
            _ => {
                if self.snapshot.take().is_some() {
                    self.partial = true;
                    Self::log(
                        output,
                        LogLevel::Warn,
                        "HLG parameter snapshot was interrupted".into(),
                    );
                }
                self.parse_topic(id, payload, output)
            }
        };
        if result.is_ok() && id != 65_533 {
            for message in &output.decoded_messages[first_message..] {
                let timestamp = message
                    .meta
                    .as_ref()
                    .and_then(|meta| meta["timestampUs"].as_str())
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(message.timestamp_ms * 1000);
                self.history
                    .push(&message.message_key, timestamp, file_offset);
            }
        }
        if let Err(error) = result {
            self.partial = true;
            if id == 65_533 {
                self.snapshot = None;
            }
            Self::log(output, LogLevel::Warn, error);
        }
    }

    fn parse_topic(
        &mut self,
        id: u16,
        payload: &[u8],
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let schema = self
            .schema
            .as_ref()
            .expect("schema is valid before records");
        let Some(decoded) = decode_topic(schema, id, payload, self.start_boot_us)? else {
            return Ok(());
        };
        let key = &decoded.message.message_key;
        let timestamp_ms = decoded.timestamp_us as f64 / 1000.0;
        for (channel_key, value, unit) in decoded.numbers {
            if self.known_channels.insert(channel_key.clone()) {
                let local_key = channel_key
                    .strip_prefix(&format!("{key}."))
                    .unwrap_or(&channel_key);
                output.new_channels.push(ChannelDescriptor {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    channel_key: channel_key.clone(),
                    display_name: local_key.to_owned(),
                    unit: unit.clone(),
                    source_message_name: Some(key.clone()),
                    source_field_key: Some(local_key.to_owned()),
                    tags: Some(vec!["hlg".into()]),
                });
            }
            output.channel_samples.push(ChannelSample {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                timestamp_ms,
                channel_key,
                value,
            });
        }
        output.decoded_messages.push(decoded.message);
        Ok(())
    }

    fn parse_loss(&self, payload: &[u8], output: &mut ProtocolOutput) -> Result<(), String> {
        if payload.len() != 16 {
            return Err("HLG loss record must contain 16 bytes".into());
        }
        let timestamp_us = le_u64(&payload[..8]);
        let affected_id = le_u16(&payload[8..10]);
        let reason = le_u16(&payload[10..12]);
        let count = le_u32(&payload[12..16]);
        output.decoded_messages.push(DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: "hlg.loss".into(),
            message_name: "hlg.loss".into(),
            timestamp_ms: timestamp_us / 1000,
            fields: vec![
                number("hlg.loss.affected_id", affected_id as f64),
                number("hlg.loss.reason", reason as f64),
                number("hlg.loss.count", count as f64),
            ],
            meta: Some(serde_json::json!({ "timestampUs": timestamp_us.to_string() })),
        });
        Self::log(
            output,
            LogLevel::Warn,
            format!("HLG lost {count} records for topic ID {affected_id} (reason {reason})"),
        );
        Ok(())
    }

    fn parse_snapshot_header(
        &mut self,
        payload: &[u8],
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        if self.snapshot.take().is_some() {
            self.partial = true;
            Self::log(
                output,
                LogLevel::Warn,
                "HLG parameter snapshot was interrupted".into(),
            );
        }
        if payload.len() != 10 || le_u16(&payload[8..10]) == 0 {
            return Err("Invalid HLG parameter snapshot header".into());
        }
        self.snapshot = Some(Snapshot {
            expected: le_u16(&payload[8..10]) as usize,
            timestamp_us: le_u64(&payload[..8]),
            parameters: Vec::new(),
        });
        Ok(())
    }

    fn parse_parameter(
        &mut self,
        payload: &[u8],
        file_offset: u64,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let Some(snapshot) = self.snapshot.as_mut() else {
            return Err("HLG parameter record appears outside a snapshot".into());
        };
        let message = decode_parameter(payload, snapshot.timestamp_us)?;
        snapshot.parameters.push((message, file_offset));
        if snapshot.parameters.len() == snapshot.expected {
            let snapshot = self.snapshot.take().unwrap();
            for (message, offset) in snapshot.parameters {
                self.history
                    .push(&message.message_key, snapshot.timestamp_us, offset);
                output.decoded_messages.push(message);
            }
        }
        Ok(())
    }
}

impl ProtocolAdapter for HlgAdapter {
    fn retained_memory_bytes(&self) -> usize {
        self.buf.capacity()
            + self.history.memory_bytes()
            + self
                .known_channels
                .iter()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
            + self.snapshot.as_ref().map_or(0, |snapshot| {
                snapshot
                    .parameters
                    .iter()
                    .map(|(message, _)| 8 + super::memory::message_bytes(message))
                    .sum::<usize>()
            })
            + self.schema.as_ref().map_or(0, |schema| {
                schema
                    .types
                    .values()
                    .map(|definition| {
                        256 + definition.name.capacity()
                            + definition
                                .fields
                                .iter()
                                .map(|field| {
                                    128 + field.name.capacity()
                                        + field.type_name.capacity()
                                        + field.comment.capacity()
                                })
                                .sum::<usize>()
                    })
                    .sum::<usize>()
                    + schema
                        .records
                        .values()
                        .map(|record| 256 + record.topic.capacity() + record.type_name.capacity())
                        .sum::<usize>()
            })
    }
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        if matches!(self.state, State::Failed(_) | State::Ended) {
            if !bytes.is_empty() {
                self.partial = true;
            }
            return ProtocolOutput::new();
        }
        self.buf.extend_from_slice(bytes);
        let mut output = ProtocolOutput::new();
        loop {
            match self.state {
                State::Header if self.buf.len() >= HEADER_SIZE => match self.read_header() {
                    Ok((size, crc)) => {
                        self.buf.drain(..HEADER_SIZE);
                        self.buf_file_offset += HEADER_SIZE as u64;
                        self.state = State::Schema { size, crc };
                    }
                    Err(error) => {
                        self.fail(&mut output, error);
                        break;
                    }
                },
                State::Schema { size, crc } if self.buf.len() >= size => {
                    if crc32(&self.buf[..size]) != crc {
                        self.fail(&mut output, "HLG schema CRC mismatch".into());
                        break;
                    }
                    match ValidSchema::parse(&self.buf[..size]) {
                        Ok(schema) => {
                            self.schema = Some(schema);
                            self.buf.drain(..size);
                            self.buf_file_offset += size as u64;
                            self.state = State::Records;
                        }
                        Err(error) => {
                            self.fail(&mut output, error);
                            break;
                        }
                    }
                }
                _ => break,
            }
        }
        if !matches!(self.state, State::Records) {
            return output;
        }
        let mut parsed = 0;
        while parsed < MAX_RECORDS_PER_RX && self.buf.len() >= 4 {
            let length = le_u16(&self.buf[2..4]) as usize;
            if length > MAX_PAYLOAD_SIZE {
                self.fail(
                    &mut output,
                    format!("HLG record payload exceeds {MAX_PAYLOAD_SIZE} bytes"),
                );
                break;
            }
            let total = length + 8;
            if self.buf.len() < total {
                break;
            }
            let record = self.buf.drain(..total).collect::<Vec<_>>();
            self.parse_record(&record, self.buf_file_offset, &mut output);
            self.buf_file_offset += total as u64;
            parsed += 1;
            if matches!(self.state, State::Ended) {
                if !self.buf.is_empty() {
                    self.partial = true;
                    Self::log(
                        &mut output,
                        LogLevel::Warn,
                        "HLG data follows the end marker".into(),
                    );
                    self.buf.clear();
                }
                break;
            }
        }
        output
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

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        Err("HLG file parser does not support TX".into())
    }

    fn has_pending_input(&self) -> bool {
        match self.state {
            State::Header => self.buf.len() >= HEADER_SIZE,
            State::Schema { size, .. } => self.buf.len() >= size,
            State::Records => {
                self.buf.len() >= 4 && self.buf.len() >= le_u16(&self.buf[2..4]) as usize + 8
            }
            State::Ended | State::Failed(_) => false,
        }
    }

    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        let mut output = ProtocolOutput::new();
        while self.has_pending_input() {
            let batch = self.on_rx(&[], 0);
            output.decoded_messages.extend(batch.decoded_messages);
            output.new_channels.extend(batch.new_channels);
            output.channel_samples.extend(batch.channel_samples);
            output.logs.extend(batch.logs);
        }
        match &self.state {
            State::Failed(error) => return Err(error.clone()),
            State::Header => return Err("Incomplete HLG file header".into()),
            State::Schema { .. } => return Err("Incomplete HLG schema".into()),
            State::Records => {
                self.partial = true;
                Self::log(
                    &mut output,
                    LogLevel::Warn,
                    "HLG file has no valid end marker (unclean close)".into(),
                );
            }
            State::Ended => {}
        }
        if !self.buf.is_empty() {
            self.partial = true;
            Self::log(
                &mut output,
                LogLevel::Warn,
                "Incomplete HLG final record discarded".into(),
            );
        }
        if self.snapshot.take().is_some() {
            self.partial = true;
            Self::log(
                &mut output,
                LogLevel::Warn,
                "Incomplete HLG parameter snapshot discarded".into(),
            );
        }
        self.history.finalize();
        Ok(InputCloseOutput {
            output,
            completeness: if self.partial {
                InputCompleteness::Partial
            } else {
                InputCompleteness::Complete
            },
        })
    }
}

fn decode_type(
    name: &str,
    types: &HashMap<String, TypeDef>,
    payload: &[u8],
    offset: &mut usize,
    prefix: &str,
    root: bool,
    timestamp_us: &mut u64,
    fields: &mut Vec<DecodedField>,
    numbers: &mut Vec<(String, f64, Option<String>)>,
) -> Result<(), String> {
    let definition = types
        .get(name)
        .ok_or_else(|| format!("Unknown HLG type {name}"))?;
    for field in &definition.fields {
        let count = field.array_length.unwrap_or(1);
        let unit = field
            .comment
            .strip_prefix('[')
            .and_then(|text| text.split_once(']'))
            .map(|(unit, _)| unit.to_owned());
        for index in 0..count {
            let key = if field.array_length.is_some() {
                format!("{prefix}.{}.{}", field.name, index + 1)
            } else {
                format!("{prefix}.{}", field.name)
            };
            if let Some(scalar) = Scalar::from_name(&field.type_name) {
                let width = scalar.width();
                let end = offset
                    .checked_add(width)
                    .ok_or("HLG payload offset overflow")?;
                let bytes = payload
                    .get(*offset..end)
                    .ok_or("HLG payload is truncated")?;
                *offset = end;
                if root
                    && field.array_length.is_none()
                    && field.name == "timestamp"
                    && matches!(scalar, Scalar::U64)
                {
                    *timestamp_us = le_u64(bytes);
                }
                if matches!(scalar, Scalar::Bool) {
                    if bytes[0] > 1 {
                        return Err(format!("Invalid HLG boolean field {key}"));
                    }
                    fields.push(DecodedField::Boolean {
                        key: key.clone(),
                        value: bytes[0] == 1,
                    });
                    numbers.push((key, bytes[0] as f64, unit.clone()));
                } else {
                    let value = scalar_value(scalar, bytes);
                    if value.is_finite() {
                        fields.push(DecodedField::Number {
                            key: key.clone(),
                            value,
                            unit: unit.clone(),
                        });
                        numbers.push((key, value, unit.clone()));
                    } else {
                        fields.push(DecodedField::String {
                            key,
                            value: value.to_string(),
                        });
                    }
                }
            } else {
                decode_type(
                    &field.type_name,
                    types,
                    payload,
                    offset,
                    &key,
                    false,
                    timestamp_us,
                    fields,
                    numbers,
                )?;
            }
        }
    }
    Ok(())
}

fn decode_parameter(payload: &[u8], timestamp_us: u64) -> Result<DecodedMessage, String> {
    if payload.len() < 5 {
        return Err("HLG parameter record is too short".into());
    }
    let id = le_u16(&payload[..2]);
    if id == 0 || id == u16::MAX {
        return Err("Invalid HLG parameter ID".into());
    }
    let name_size = le_u16(&payload[3..5]) as usize;
    let name_end = 5usize
        .checked_add(name_size)
        .ok_or("HLG parameter name size overflow")?;
    let name = std::str::from_utf8(
        payload
            .get(5..name_end)
            .ok_or("HLG parameter name is truncated")?,
    )
    .map_err(|_| "HLG parameter name is not UTF-8")?;
    if name.is_empty() {
        return Err("HLG parameter name is empty".into());
    }
    let value = &payload[name_end..];
    let key = format!("hlg.parameter.{name}");
    let mut fields = vec![number(&format!("{key}.id"), id as f64)];
    match payload[2] {
        1..=6 => {
            let scalar = match payload[2] {
                1 => Scalar::Bool,
                2 => Scalar::I32,
                3 => Scalar::U32,
                4 => Scalar::I64,
                5 => Scalar::U64,
                _ => Scalar::F32,
            };
            if value.is_empty() || value.len() % scalar.width() != 0 {
                return Err(format!("Invalid HLG parameter value size for {name}"));
            }
            let mut values = Vec::new();
            for item in value.chunks_exact(scalar.width()) {
                if matches!(scalar, Scalar::Bool) && item[0] > 1 {
                    return Err(format!("Invalid HLG boolean parameter {name}"));
                }
                values.push(scalar_value(scalar, item));
            }
            if values.len() == 1 {
                if matches!(scalar, Scalar::Bool) {
                    fields.push(DecodedField::Boolean {
                        key: format!("{key}.value"),
                        value: values[0] != 0.0,
                    });
                } else if values[0].is_finite() {
                    fields.push(number(&format!("{key}.value"), values[0]));
                } else {
                    fields.push(DecodedField::String {
                        key: format!("{key}.value"),
                        value: values[0].to_string(),
                    });
                }
            } else {
                fields.push(DecodedField::Array {
                    key: format!("{key}.value"),
                    value: values
                        .into_iter()
                        .map(|value| {
                            if value.is_finite() {
                                serde_json::json!(value)
                            } else {
                                serde_json::json!(value.to_string())
                            }
                        })
                        .collect(),
                });
            }
        }
        7 => fields.push(DecodedField::Array {
            key: format!("{key}.value"),
            value: value.iter().map(|byte| serde_json::json!(byte)).collect(),
        }),
        8 => {
            let end = value
                .iter()
                .position(|byte| *byte == 0)
                .unwrap_or(value.len());
            let text = std::str::from_utf8(&value[..end])
                .map_err(|_| "HLG string parameter is not UTF-8")?;
            fields.push(DecodedField::String {
                key: format!("{key}.value"),
                value: text.to_owned(),
            });
        }
        code => return Err(format!("Unknown HLG parameter value type {code}")),
    }
    Ok(DecodedMessage {
        session_id: String::new(),
        peer_id: None,
        peer_addr: None,
        message_key: key.clone(),
        message_name: key,
        timestamp_ms: timestamp_us / 1000,
        fields,
        meta: Some(
            serde_json::json!({ "snapshotTimestampUs": timestamp_us.to_string(), "parameterType": payload[2] }),
        ),
    })
}

fn number(key: &str, value: f64) -> DecodedField {
    DecodedField::Number {
        key: key.to_owned(),
        value,
        unit: None,
    }
}

fn scalar_value(kind: Scalar, bytes: &[u8]) -> f64 {
    match kind {
        Scalar::Bool | Scalar::U8 => bytes[0] as f64,
        Scalar::I8 => (bytes[0] as i8) as f64,
        Scalar::I16 => i16::from_le_bytes(bytes.try_into().unwrap()) as f64,
        Scalar::U16 => le_u16(bytes) as f64,
        Scalar::I32 => i32::from_le_bytes(bytes.try_into().unwrap()) as f64,
        Scalar::U32 => le_u32(bytes) as f64,
        Scalar::I64 => i64::from_le_bytes(bytes.try_into().unwrap()) as f64,
        Scalar::U64 => le_u64(bytes) as f64,
        Scalar::F32 => f32::from_le_bytes(bytes.try_into().unwrap()) as f64,
        Scalar::F64 => f64::from_le_bytes(bytes.try_into().unwrap()),
    }
}

fn le_u16(bytes: &[u8]) -> u16 {
    u16::from_le_bytes(bytes.try_into().unwrap())
}
fn le_u32(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes.try_into().unwrap())
}
fn le_u64(bytes: &[u8]) -> u64 {
    u64::from_le_bytes(bytes.try_into().unwrap())
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for byte in bytes {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    !crc
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/hlg.rs"]
mod tests;
