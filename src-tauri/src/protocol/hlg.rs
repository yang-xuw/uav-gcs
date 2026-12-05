mod layout;
mod messages;
mod parameters;
use super::message_history::MessageHistoryIndex;
use layout::TopicLayout;
use parameters::{decode_parameter, Snapshot};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use serde::Deserialize;

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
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
    /// Topic layouts in schema order; parser state is indexed the same way.
    topics: Vec<TopicLayout>,
    indices: HashMap<u16, usize>,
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
        let mut layouts = Vec::new();
        let mut indices = HashMap::new();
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
            type_size(&record.type_name, &types, &mut HashSet::new())?;
            if indices.insert(record.id, layouts.len()).is_some() {
                return Err("HLG schema has a duplicate record ID".into());
            }
            layouts.push(TopicLayout::new(
                record.id,
                &record.topic,
                &record.type_name,
                &types,
            )?);
        }
        Ok(Self {
            topics: layouts,
            indices,
        })
    }

    fn topic(&self, id: u16) -> Option<&TopicLayout> {
        self.indices.get(&id).map(|&index| &self.topics[index])
    }
}

/// Load state of one topic. A large log has millions of records, so each one
/// only reads its values and appends them.
#[derive(Default)]
struct TopicState {
    /// Per leaf: whether its channel has been announced.
    announced: Vec<bool>,
    /// The parser batch whose sample series `slots` index.
    slots_batch: u64,
    slots: Vec<usize>,
    values: Vec<f64>,
    /// The latest record's payload, decoded again for the end-of-file summary.
    latest: Option<Vec<u8>>,
}

impl TopicState {
    fn memory_bytes(&self) -> usize {
        64 + self.announced.capacity()
            + (self.slots.capacity() + self.values.capacity()) * 8
            + self.latest.as_ref().map_or(0, Vec::capacity)
    }
}

enum State {
    Header,
    Schema { size: usize, crc: u32 },
    Records,
    Ended,
    Failed(String),
}

pub struct HlgAdapter {
    state: State,
    buf: Vec<u8>,
    schema: Option<ValidSchema>,
    /// One entry per topic of `schema`, in schema order.
    topics: Vec<TopicState>,
    /// Counts `on_rx` calls; each returns a new set of sample series.
    batch: u64,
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
            topics: Vec::new(),
            batch: 0,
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
                self.parse_loss(payload, output).map(|timestamp_us| {
                    self.history.push("hlg.loss", timestamp_us, file_offset);
                })
            }
            65_534 => self.parse_snapshot_header(payload, file_offset, output),
            65_533 => self.parse_parameter(payload, output),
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
                self.parse_topic(id, payload, file_offset, output)
            }
        };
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
        file_offset: u64,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let schema = self
            .schema
            .as_ref()
            .expect("schema is valid before records");
        let Some(&index) = schema.indices.get(&id) else {
            return Ok(());
        };
        let layout = &schema.topics[index];
        let state = &mut self.topics[index];
        let timestamp_us = layout.decode(payload, self.start_boot_us, &mut state.values)?;
        self.history
            .push(&layout.message_key, timestamp_us, file_offset);
        let latest = state.latest.get_or_insert_with(Vec::new);
        latest.clear();
        latest.extend_from_slice(payload);

        if state.slots_batch != self.batch {
            state.slots_batch = self.batch;
            state.slots.clear();
            state.slots.extend(
                layout
                    .leaves
                    .iter()
                    .map(|leaf| output.channel_samples.slot(&leaf.channel_key)),
            );
        }
        let timestamp_ms = timestamp_us as f64 / 1000.0;
        for (index, leaf) in layout.leaves.iter().enumerate() {
            let value = state.values[index];
            // Values that are not finite remain visible as message text only.
            if !value.is_finite() {
                continue;
            }
            if !state.announced[index] {
                state.announced[index] = true;
                if self.known_channels.insert(leaf.channel_key.clone()) {
                    output.new_channels.push(ChannelDescriptor {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        channel_key: leaf.channel_key.clone(),
                        display_name: leaf.local_key.clone(),
                        unit: leaf.unit.clone(),
                        source_message_name: Some(layout.message_key.clone()),
                        source_field_key: Some(leaf.local_key.clone()),
                        tags: Some(vec!["hlg".into()]),
                    });
                }
            }
            output
                .channel_samples
                .push_to(state.slots[index], timestamp_ms, value);
        }
        Ok(())
    }

    /// One summary message per topic: its latest record and record count.
    fn latest_messages(&self) -> Vec<DecodedMessage> {
        let Some(schema) = &self.schema else {
            return Vec::new();
        };
        let mut values = Vec::new();
        schema
            .topics
            .iter()
            .zip(&self.topics)
            .filter_map(|(layout, state)| {
                let timestamp_us = layout
                    .decode(state.latest.as_ref()?, self.start_boot_us, &mut values)
                    .ok()?;
                let mut message = layout.message(timestamp_us, &values);
                if let Some(meta) = message.meta.as_mut().and_then(|meta| meta.as_object_mut()) {
                    meta.insert(
                        "recordCount".into(),
                        self.history.count(&layout.message_key).into(),
                    );
                }
                Some(message)
            })
            .collect()
    }

    /// Returns the loss record's source time in microseconds.
    fn parse_loss(&self, payload: &[u8], output: &mut ProtocolOutput) -> Result<u64, String> {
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
        Ok(timestamp_us)
    }

    fn parse_snapshot_header(
        &mut self,
        payload: &[u8],
        file_offset: u64,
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
            file_offset,
            expected: le_u16(&payload[8..10]) as usize,
            timestamp_us: le_u64(&payload[..8]),
            parameters: Vec::new(),
            ids: HashSet::new(),
            names: HashSet::new(),
        });
        Ok(())
    }

    fn parse_parameter(
        &mut self,
        payload: &[u8],
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        let Some(snapshot) = self.snapshot.as_mut() else {
            return Err("HLG parameter record appears outside a snapshot".into());
        };
        let parameter = decode_parameter(payload)?;
        if !snapshot.ids.insert(parameter.parameter_id)
            || !snapshot.names.insert(parameter.name.clone())
        {
            return Err("Duplicate parameter in HLG snapshot".into());
        }
        snapshot.parameters.push(parameter);
        if snapshot.parameters.len() == snapshot.expected {
            let snapshot = self.snapshot.take().unwrap();
            output.protocol_events.push(
                crate::protocol::events::ProtocolEvent::LogParameterSnapshot(
                    crate::session::types::LogParameterSnapshot {
                        session_id: String::new(),
                        snapshot_id: snapshot.file_offset.to_string(),
                        timestamp_us: snapshot.timestamp_us.to_string(),
                        parameters: snapshot.parameters,
                    },
                ),
            );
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
                    .map(|parameter| {
                        128 + parameter.name.capacity()
                            + parameter.param_type.capacity()
                            + super::memory::json_bytes(&parameter.value)
                    })
                    .sum::<usize>()
                    + snapshot.ids.capacity() * 8
                    + snapshot
                        .names
                        .iter()
                        .map(|name| 32 + name.capacity())
                        .sum::<usize>()
            })
            + self.schema.as_ref().map_or(0, |schema| {
                schema
                    .topics
                    .iter()
                    .map(TopicLayout::memory_bytes)
                    .sum::<usize>()
            })
            + self
                .topics
                .iter()
                .map(TopicState::memory_bytes)
                .sum::<usize>()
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
                            self.topics = schema
                                .topics
                                .iter()
                                .map(|layout| TopicState {
                                    announced: vec![false; layout.leaves.len()],
                                    ..TopicState::default()
                                })
                                .collect();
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
        self.batch += 1;
        // Records are read in place and the buffer is shifted once per batch.
        let mut buf = std::mem::take(&mut self.buf);
        let mut offset = 0;
        let mut parsed = 0;
        while parsed < MAX_RECORDS_PER_RX && buf.len() - offset >= 4 {
            let length = le_u16(&buf[offset + 2..offset + 4]) as usize;
            if length > MAX_PAYLOAD_SIZE {
                self.fail(
                    &mut output,
                    format!("HLG record payload exceeds {MAX_PAYLOAD_SIZE} bytes"),
                );
                return output;
            }
            let total = length + 8;
            if buf.len() - offset < total {
                break;
            }
            self.parse_record(
                &buf[offset..offset + total],
                self.buf_file_offset,
                &mut output,
            );
            self.buf_file_offset += total as u64;
            offset += total;
            parsed += 1;
            if matches!(self.state, State::Ended) {
                if offset < buf.len() {
                    self.partial = true;
                    Self::log(
                        &mut output,
                        LogLevel::Warn,
                        "HLG data follows the end marker".into(),
                    );
                    offset = buf.len();
                }
                break;
            }
        }
        buf.drain(..offset);
        self.buf = buf;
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
            output.append(self.on_rx(&[], 0));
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
        let mut messages = self.latest_messages();
        messages.sort_by(|left, right| left.message_key.cmp(&right.message_key));
        output.decoded_messages.extend(messages);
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
    crc32fast::hash(bytes)
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/hlg.rs"]
mod tests;
