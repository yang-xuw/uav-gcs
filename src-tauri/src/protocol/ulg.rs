use std::collections::{HashMap, HashSet};

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
};

const ULOG_MAGIC: &[u8; 7] = b"ULog\x01\x12\x35";
const HEADER_SIZE: usize = 16;
const MESSAGE_HEADER_SIZE: usize = 3;
const MAX_MESSAGES_PER_ON_RX: usize = 800;
const MAX_BUFFERED_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct UlgSamplePoint {
    timestamp_ms: u64,
    value: f64,
}

#[derive(Debug, Clone)]
struct UlgFieldDef {
    type_name: String,
    name: String,
    array_len: usize,
}

#[derive(Debug, Clone)]
struct UlgFormatDef {
    fields: Vec<UlgFieldDef>,
}

#[derive(Debug, Clone)]
struct UlgSubscription {
    multi_id: u8,
    message_name: String,
}

#[derive(Debug, Clone, Copy)]
enum UlgPrimitive {
    Bool,
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    Float,
    Double,
    Char,
}

impl UlgPrimitive {
    fn from_type_name(type_name: &str) -> Option<Self> {
        match type_name {
            "bool" => Some(Self::Bool),
            "int8_t" => Some(Self::I8),
            "uint8_t" => Some(Self::U8),
            "int16_t" => Some(Self::I16),
            "uint16_t" => Some(Self::U16),
            "int32_t" => Some(Self::I32),
            "uint32_t" => Some(Self::U32),
            "int64_t" => Some(Self::I64),
            "uint64_t" => Some(Self::U64),
            "float" => Some(Self::Float),
            "double" => Some(Self::Double),
            "char" => Some(Self::Char),
            _ => None,
        }
    }

    fn size(self) -> usize {
        match self {
            Self::Bool | Self::I8 | Self::U8 | Self::Char => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 | Self::Float => 4,
            Self::I64 | Self::U64 | Self::Double => 8,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PrimitiveRead {
    value: f64,
    unsigned: Option<u64>,
}

#[derive(Debug, Clone)]
struct ParsedNumericField {
    local_key: String,
    value: f64,
    unit: Option<&'static str>,
    timestamp_us: Option<u64>,
}

enum UlgState {
    ReadingHeader,
    Messages,
    Failed(String),
}

pub struct UlgAdapter {
    state: UlgState,
    buf: Vec<u8>,
    formats: HashMap<String, UlgFormatDef>,
    subscriptions: HashMap<u16, UlgSubscription>,
    known_channels: HashSet<String>,
    sample_buffers: HashMap<String, Vec<UlgSamplePoint>>,
    data_messages_seen: u64,
    messages_seen: u64,
    latest_messages: HashMap<String, DecodedMessage>,
    completeness: InputCompleteness,
    start_timestamp_us: u64,
    warned_unknown_msg_ids: HashSet<u16>,
}

impl UlgAdapter {
    pub fn new() -> Self {
        Self {
            state: UlgState::ReadingHeader,
            buf: Vec::with_capacity(65536),
            formats: HashMap::new(),
            subscriptions: HashMap::new(),
            known_channels: HashSet::new(),
            sample_buffers: HashMap::new(),
            data_messages_seen: 0,
            messages_seen: 0,
            latest_messages: HashMap::new(),
            completeness: InputCompleteness::Complete,
            start_timestamp_us: 0,
            warned_unknown_msg_ids: HashSet::new(),
        }
    }

    fn try_parse_header(buf: &[u8]) -> Result<(u8, u64), String> {
        debug_assert!(buf.len() >= HEADER_SIZE);
        if &buf[0..7] != ULOG_MAGIC {
            return Err("Invalid ULG magic bytes".into());
        }
        let version = buf[7];
        let timestamp = u64::from_le_bytes([
            buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], buf[15],
        ]);
        Ok((version, timestamp))
    }

    fn push_log(output: &mut ProtocolOutput, level: LogLevel, message: String) {
        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: 0,
            level,
            message,
        });
    }

    fn parse_format_message(&mut self, payload: &[u8], output: &mut ProtocolOutput) {
        let text = String::from_utf8_lossy(payload)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        let Some((message_name, field_text)) = text.split_once(':') else {
            Self::push_log(
                output,
                LogLevel::Warn,
                format!("ULG format message missing ':' separator: {}", text),
            );
            return;
        };

        let message_name = message_name.trim();
        if message_name.is_empty() {
            Self::push_log(output, LogLevel::Warn, "ULG format has empty name".into());
            return;
        }

        let mut fields = Vec::new();
        for raw_field in field_text.split(';') {
            let raw_field = raw_field.trim();
            if raw_field.is_empty() {
                continue;
            }
            match parse_field_def(raw_field) {
                Some(field) => fields.push(field),
                None => Self::push_log(
                    output,
                    LogLevel::Warn,
                    format!("ULG format field could not be parsed: {}", raw_field),
                ),
            }
        }

        self.formats
            .insert(message_name.to_string(), UlgFormatDef { fields });
    }

    fn parse_add_logged_message(&mut self, payload: &[u8], output: &mut ProtocolOutput) {
        if payload.len() < 3 {
            Self::push_log(
                output,
                LogLevel::Warn,
                "ULG add-logged-message payload is too small".into(),
            );
            self.completeness = InputCompleteness::Partial;
            return;
        }

        let multi_id = payload[0];
        let msg_id = u16::from_le_bytes([payload[1], payload[2]]);
        let message_name = String::from_utf8_lossy(&payload[3..])
            .trim_end_matches('\0')
            .trim()
            .to_string();
        if message_name.is_empty() {
            Self::push_log(
                output,
                LogLevel::Warn,
                format!("ULG subscription {} has empty message name", msg_id),
            );
            return;
        }

        self.subscriptions.insert(
            msg_id,
            UlgSubscription {
                multi_id,
                message_name,
            },
        );
    }

    fn parse_remove_logged_message(&mut self, payload: &[u8]) {
        if payload.len() >= 2 {
            let msg_id = u16::from_le_bytes([payload[0], payload[1]]);
            self.subscriptions.remove(&msg_id);
        }
    }

    fn parse_data_message(&mut self, payload: &[u8], output: &mut ProtocolOutput) {
        if payload.len() < 2 {
            Self::push_log(
                output,
                LogLevel::Warn,
                "ULG data message payload is too small".into(),
            );
            self.completeness = InputCompleteness::Partial;
            return;
        }

        let msg_id = u16::from_le_bytes([payload[0], payload[1]]);
        let Some(subscription) = self.subscriptions.get(&msg_id).cloned() else {
            if self.warned_unknown_msg_ids.insert(msg_id) {
                Self::push_log(
                    output,
                    LogLevel::Warn,
                    format!("ULG data references unknown subscription id {}", msg_id),
                );
            }
            return;
        };

        let Some(format) = self.formats.get(&subscription.message_name).cloned() else {
            Self::push_log(
                output,
                LogLevel::Warn,
                format!(
                    "ULG data references unknown format {}",
                    subscription.message_name
                ),
            );
            return;
        };

        let data = &payload[2..];
        let mut fields = Vec::new();
        let mut visiting = HashSet::new();
        let consumed = match self.parse_format_values(
            &format,
            data,
            0,
            "",
            &mut visiting,
            &mut fields,
            true,
        ) {
            Ok(consumed) => consumed,
            Err(error) => {
                Self::push_log(
                    output,
                    LogLevel::Warn,
                    format!(
                        "Failed to parse ULG data for {}: {}",
                        subscription.message_name, error
                    ),
                );
                self.completeness = InputCompleteness::Partial;
                return;
            }
        };

        if consumed > data.len() {
            Self::push_log(
                output,
                LogLevel::Warn,
                format!(
                    "ULG data for {} is truncated ({} > {})",
                    subscription.message_name,
                    consumed,
                    data.len()
                ),
            );
            self.completeness = InputCompleteness::Partial;
            return;
        }

        let message_key = message_key(&subscription.message_name, subscription.multi_id);
        let timestamp_us = fields
            .iter()
            .find_map(|field| field.timestamp_us)
            .unwrap_or(self.start_timestamp_us);
        let timestamp_ms = timestamp_us / 1000;
        self.data_messages_seen = self.data_messages_seen.saturating_add(1);
        append_flight_overview_fields(&subscription.message_name, &mut fields);

        let mut decoded_fields = Vec::with_capacity(fields.len());
        for field in fields {
            let channel_key = format!("{}.{}", message_key, field.local_key);
            decoded_fields.push(DecodedField::Number {
                key: channel_key.clone(),
                value: field.value,
                unit: field.unit.map(str::to_string),
            });

            self.record_channel(
                output,
                &message_key,
                &field.local_key,
                channel_key,
                field.value,
                field.unit,
                timestamp_ms,
            );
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
                fields: decoded_fields,
                meta: None,
            },
        );
    }

    fn record_channel(
        &mut self,
        output: &mut ProtocolOutput,
        message_name: &str,
        field_key: &str,
        channel_key: String,
        value: f64,
        unit: Option<&'static str>,
        timestamp_ms: u64,
    ) {
        if self.known_channels.insert(channel_key.clone()) {
            output.new_channels.push(ChannelDescriptor {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                channel_key: channel_key.clone(),
                display_name: field_key.to_string(),
                unit: unit.map(str::to_string),
                source_message_name: Some(message_name.to_string()),
                source_field_key: Some(field_key.to_string()),
                tags: Some(vec!["ulg".into()]),
            });
        }

        let samples = self.sample_buffers.entry(channel_key.clone()).or_default();
        samples.push(UlgSamplePoint {
            timestamp_ms,
            value,
        });
    }

    fn parse_format_values(
        &self,
        format: &UlgFormatDef,
        data: &[u8],
        mut offset: usize,
        prefix: &str,
        visiting: &mut HashSet<String>,
        fields: &mut Vec<ParsedNumericField>,
        allow_omitted_trailing_padding: bool,
    ) -> Result<usize, String> {
        for (field_index, field) in format.fields.iter().enumerate() {
            let field_prefix = join_key(prefix, &field.name);
            let field_size = self.field_size(field, visiting)?;

            if field.name.starts_with("_padding") {
                let is_trailing_field = field_index + 1 == format.fields.len();
                if allow_omitted_trailing_padding
                    && is_trailing_field
                    && offset.saturating_add(field_size) > data.len()
                {
                    offset = data.len();
                } else {
                    offset = offset.saturating_add(field_size);
                }
                continue;
            }

            if let Some(primitive) = UlgPrimitive::from_type_name(&field.type_name) {
                let primitive_size = primitive.size();
                for index in 0..field.array_len {
                    if offset + primitive_size > data.len() {
                        return Err(format!("Unexpected end of payload at {}", field_prefix));
                    }

                    if !matches!(primitive, UlgPrimitive::Char) {
                        let read = read_primitive(data, offset, primitive)?;
                        let local_key = if field.array_len > 1 {
                            format!("{}.{}", field_prefix, index + 1)
                        } else {
                            field_prefix.clone()
                        };
                        let leaf = field.name.as_str();
                        let is_timestamp = is_timestamp_field(leaf);
                        fields.push(ParsedNumericField {
                            local_key,
                            value: if is_timestamp {
                                read.value / 1_000_000.0
                            } else {
                                read.value
                            },
                            unit: if is_timestamp { Some("s") } else { None },
                            timestamp_us: if leaf == "timestamp" {
                                read.unsigned
                            } else {
                                None
                            },
                        });
                    }

                    offset += primitive_size;
                }
            } else {
                let Some(nested_format) = self.formats.get(&field.type_name) else {
                    return Err(format!("Unknown nested ULG type {}", field.type_name));
                };

                for index in 0..field.array_len {
                    let nested_prefix = if field.array_len > 1 {
                        format!("{}.{}", field_prefix, index + 1)
                    } else {
                        field_prefix.clone()
                    };
                    if !visiting.insert(field.type_name.clone()) {
                        return Err(format!("Recursive ULG type {}", field.type_name));
                    }
                    offset = self.parse_format_values(
                        nested_format,
                        data,
                        offset,
                        &nested_prefix,
                        visiting,
                        fields,
                        false,
                    )?;
                    visiting.remove(&field.type_name);
                }
            }
        }

        Ok(offset)
    }

    fn field_size(
        &self,
        field: &UlgFieldDef,
        visiting: &mut HashSet<String>,
    ) -> Result<usize, String> {
        if let Some(primitive) = UlgPrimitive::from_type_name(&field.type_name) {
            return Ok(primitive.size().saturating_mul(field.array_len));
        }

        let Some(format) = self.formats.get(&field.type_name) else {
            return Err(format!("Unknown ULG type {}", field.type_name));
        };
        if !visiting.insert(field.type_name.clone()) {
            return Err(format!("Recursive ULG type {}", field.type_name));
        }

        let mut size = 0usize;
        for nested in &format.fields {
            size = size.saturating_add(self.field_size(nested, visiting)?);
        }
        visiting.remove(&field.type_name);

        Ok(size.saturating_mul(field.array_len))
    }

    fn retained_sample_count(&self) -> usize {
        self.sample_buffers.values().map(Vec::len).sum()
    }

    fn retained_samples_per_channel(&self) -> usize {
        self.sample_buffers
            .values()
            .map(Vec::len)
            .max()
            .unwrap_or(0)
    }

    fn build_retained_sample_output(&self) -> Vec<ChannelSample> {
        let mut samples = Vec::with_capacity(self.retained_sample_count());
        for (channel_key, points) in &self.sample_buffers {
            for point in points {
                samples.push(ChannelSample {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    timestamp_ms: point.timestamp_ms,
                    channel_key: channel_key.clone(),
                    value: point.value,
                });
            }
        }
        samples
    }

    fn try_parse_message(&mut self, offset: usize) -> Option<(ProtocolOutput, usize)> {
        if self.buf.len().saturating_sub(offset) < MESSAGE_HEADER_SIZE {
            return None;
        }

        let msg_size = u16::from_le_bytes([self.buf[offset], self.buf[offset + 1]]) as usize;
        let msg_type = self.buf[offset + 2] as char;
        let payload_start = offset + MESSAGE_HEADER_SIZE;
        let payload_end = payload_start + msg_size;
        if payload_end > self.buf.len() {
            return None;
        }

        let payload = self.buf[payload_start..payload_end].to_vec();
        let mut output = ProtocolOutput::new();

        match msg_type {
            'F' => self.parse_format_message(&payload, &mut output),
            'A' => self.parse_add_logged_message(&payload, &mut output),
            'R' => self.parse_remove_logged_message(&payload),
            'D' => self.parse_data_message(&payload, &mut output),
            'O' => Self::push_log(
                &mut output,
                LogLevel::Warn,
                "ULG dropout message present in log".into(),
            ),
            _ => {}
        }

        self.messages_seen = self.messages_seen.saturating_add(1);
        Some((output, payload_end))
    }

    fn has_complete_buffered_message(&self) -> bool {
        match self.state {
            UlgState::Failed(_) => false,
            UlgState::ReadingHeader => self.buf.len() >= HEADER_SIZE,
            UlgState::Messages => {
                if self.buf.len() < MESSAGE_HEADER_SIZE {
                    return false;
                }
                let msg_size = u16::from_le_bytes([self.buf[0], self.buf[1]]) as usize;
                self.buf.len() >= MESSAGE_HEADER_SIZE + msg_size
            }
        }
    }
}

impl ProtocolAdapter for UlgAdapter {
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        self.buf.extend_from_slice(bytes);

        if let UlgState::Failed(_) = &self.state {
            return ProtocolOutput::new();
        }

        if matches!(self.state, UlgState::ReadingHeader) {
            if self.buf.len() < HEADER_SIZE {
                return ProtocolOutput::new();
            }

            match Self::try_parse_header(&self.buf[..HEADER_SIZE]) {
                Ok((_version, timestamp)) => {
                    self.start_timestamp_us = timestamp;
                    self.state = UlgState::Messages;
                    self.buf.drain(..HEADER_SIZE);
                }
                Err(error) => {
                    self.state = UlgState::Failed(error.clone());
                    return ProtocolOutput {
                        logs: vec![SessionLogEntry {
                            session_id: String::new(),
                            peer_id: None,
                            peer_addr: None,
                            timestamp_ms: 0,
                            level: LogLevel::Error,
                            message: format!("ULG header rejected: {}", error),
                        }],
                        ..ProtocolOutput::new()
                    };
                }
            }
        }

        let mut output = ProtocolOutput::new();
        let mut offset = 0usize;
        let mut batch_messages = 0usize;

        while batch_messages < MAX_MESSAGES_PER_ON_RX {
            let Some((message_output, next_offset)) = self.try_parse_message(offset) else {
                break;
            };

            output
                .decoded_messages
                .extend(message_output.decoded_messages);
            output.new_channels.extend(message_output.new_channels);
            output
                .channel_samples
                .extend(message_output.channel_samples);
            output.logs.extend(message_output.logs);
            offset = next_offset;
            batch_messages += 1;

            if self.completeness == InputCompleteness::Partial {
                break;
            }
        }

        if offset > 0 {
            self.buf.drain(..offset);
        }

        if self.buf.len() > MAX_BUFFERED_BYTES {
            self.completeness = InputCompleteness::Partial;
            output.logs.push(SessionLogEntry {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                timestamp_ms: 0,
                level: LogLevel::Warn,
                message: "ULG parser buffer overflow; discarded buffered bytes".into(),
            });
            self.buf.clear();
        }

        output
    }

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        Err("ULG parser does not support TX".into())
    }

    fn has_pending_input(&self) -> bool {
        self.has_complete_buffered_message()
    }

    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        match &self.state {
            UlgState::Failed(reason) => Err(reason.clone()),
            UlgState::ReadingHeader => {
                if self.buf.is_empty() {
                    Err("Empty ULG file".into())
                } else {
                    Err("ULG file too small".into())
                }
            }
            UlgState::Messages => {
                let mut output = ProtocolOutput::new();
                let mut latest = self.latest_messages.values().cloned().collect::<Vec<_>>();
                latest.sort_by(|a, b| a.message_key.cmp(&b.message_key));
                for message in &mut latest {
                    message.meta = Some(serde_json::json!({
                        "ulgMessages": self.messages_seen,
                        "ulgDataMessages": self.data_messages_seen,
                        "retainedSamples": self.retained_sample_count(),
                        "samplesPerChannel": self.retained_samples_per_channel(),
                    }));
                }
                output.decoded_messages = latest;
                output.channel_samples = self.build_retained_sample_output();

                if !self.buf.is_empty() {
                    output.logs.push(SessionLogEntry {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: 0,
                        level: LogLevel::Warn,
                        message: format!(
                            "ULG file truncated: {} trailing bytes at end",
                            self.buf.len()
                        ),
                    });
                    Ok(InputCloseOutput {
                        output,
                        completeness: InputCompleteness::Partial,
                    })
                } else {
                    output.logs.push(SessionLogEntry {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: 0,
                        level: LogLevel::Info,
                        message: format!(
                            "ULG parsed {} messages, {} data records, {} retained samples",
                            self.messages_seen,
                            self.data_messages_seen,
                            self.retained_sample_count()
                        ),
                    });
                    Ok(InputCloseOutput {
                        output,
                        completeness: self.completeness,
                    })
                }
            }
        }
    }
}

fn parse_field_def(raw_field: &str) -> Option<UlgFieldDef> {
    let mut parts = raw_field.split_whitespace();
    let raw_type = parts.next()?;
    let raw_name = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let (type_name, type_array_len) = split_array_suffix(raw_type)?;
    let (name, name_array_len) = split_array_suffix(raw_name)?;
    let array_len = match (type_array_len, name_array_len) {
        (Some(type_len), Some(name_len)) if type_len != name_len => return None,
        (Some(type_len), _) => type_len,
        (_, Some(name_len)) => name_len,
        (None, None) => 1,
    };
    Some(UlgFieldDef {
        type_name,
        name,
        array_len,
    })
}

fn split_array_suffix(value: &str) -> Option<(String, Option<usize>)> {
    let Some(open) = value.find('[') else {
        return Some((value.to_string(), None));
    };
    if !value.ends_with(']') || open == 0 {
        return None;
    }
    let len_text = &value[open + 1..value.len() - 1];
    let len = len_text.parse::<usize>().ok()?;
    Some((value[..open].to_string(), Some(len)))
}

fn read_primitive(
    buf: &[u8],
    offset: usize,
    primitive: UlgPrimitive,
) -> Result<PrimitiveRead, String> {
    let size = primitive.size();
    if offset + size > buf.len() {
        return Err(format!("Out of bounds reading ULG primitive at {}", offset));
    }

    let read = match primitive {
        UlgPrimitive::Bool => PrimitiveRead {
            value: if buf[offset] == 0 { 0.0 } else { 1.0 },
            unsigned: Some(buf[offset] as u64),
        },
        UlgPrimitive::I8 => PrimitiveRead {
            value: i8::from_le_bytes([buf[offset]]) as f64,
            unsigned: None,
        },
        UlgPrimitive::U8 => PrimitiveRead {
            value: buf[offset] as f64,
            unsigned: Some(buf[offset] as u64),
        },
        UlgPrimitive::I16 => {
            let value = i16::from_le_bytes([buf[offset], buf[offset + 1]]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U16 => {
            let value = u16::from_le_bytes([buf[offset], buf[offset + 1]]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value as u64),
            }
        }
        UlgPrimitive::I32 => {
            let value = i32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U32 => {
            let value = u32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value as u64),
            }
        }
        UlgPrimitive::I64 => {
            let value = i64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U64 => {
            let value = u64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value),
            }
        }
        UlgPrimitive::Float => {
            let value = f32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::Double => {
            let value = f64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value,
                unsigned: None,
            }
        }
        UlgPrimitive::Char => PrimitiveRead {
            value: buf[offset] as f64,
            unsigned: Some(buf[offset] as u64),
        },
    };

    Ok(read)
}

fn join_key(prefix: &str, name: &str) -> String {
    if prefix.is_empty() {
        name.to_string()
    } else {
        format!("{}.{}", prefix, name)
    }
}

fn is_timestamp_field(name: &str) -> bool {
    matches!(name, "timestamp" | "timestamp_sample" | "time_utc_usec")
}

fn message_key(message_name: &str, multi_id: u8) -> String {
    if multi_id == 0 {
        message_name.to_string()
    } else {
        format!("{}#{}", message_name, multi_id)
    }
}

fn append_flight_overview_fields(message_name: &str, fields: &mut Vec<ParsedNumericField>) {
    let value = |key: &str| {
        fields
            .iter()
            .find(|field| field.local_key == key)
            .map(|field| field.value)
    };
    let mut derived = Vec::new();

    let mut push = |local_key: &str, value: f64, unit: Option<&'static str>| {
        if value.is_finite()
            && !fields.iter().any(|field| field.local_key == local_key)
            && !derived
                .iter()
                .any(|field: &ParsedNumericField| field.local_key == local_key)
        {
            derived.push(ParsedNumericField {
                local_key: local_key.to_string(),
                value,
                unit,
                timestamp_us: None,
            });
        }
    };

    match message_name {
        "vehicle_attitude" => {
            if let (Some(w), Some(x), Some(y), Some(z)) =
                (value("q.1"), value("q.2"), value("q.3"), value("q.4"))
            {
                let (roll, pitch, yaw) = quaternion_to_euler_degrees(w, x, y, z);
                push("roll_deg", roll, Some("deg"));
                push("pitch_deg", pitch, Some("deg"));
                push("yaw_deg", yaw, Some("deg"));
            }
        }
        "vehicle_attitude_setpoint" => {
            if let (Some(w), Some(x), Some(y), Some(z)) = (
                value("q_d.1"),
                value("q_d.2"),
                value("q_d.3"),
                value("q_d.4"),
            ) {
                let (roll, pitch, yaw) = quaternion_to_euler_degrees(w, x, y, z);
                push("roll_setpoint_deg", roll, Some("deg"));
                push("pitch_setpoint_deg", pitch, Some("deg"));
                push("yaw_setpoint_deg", yaw, Some("deg"));
            } else {
                for (source, target) in [
                    ("roll_body", "roll_setpoint_deg"),
                    ("pitch_body", "pitch_setpoint_deg"),
                    ("yaw_body", "yaw_setpoint_deg"),
                    ("roll_d", "roll_setpoint_deg"),
                    ("pitch_d", "pitch_setpoint_deg"),
                    ("yaw_d", "yaw_setpoint_deg"),
                ] {
                    if let Some(radians) = value(source) {
                        push(target, radians.to_degrees(), Some("deg"));
                    }
                }
            }
        }
        "vehicle_angular_velocity" => {
            for (source, target) in [
                ("xyz.1", "roll_rate_deg_s"),
                ("xyz.2", "pitch_rate_deg_s"),
                ("xyz.3", "yaw_rate_deg_s"),
            ] {
                if let Some(radians_per_second) = value(source) {
                    push(target, radians_per_second.to_degrees(), Some("deg/s"));
                }
            }
        }
        "vehicle_rates_setpoint" => {
            for (source, target) in [
                ("roll", "roll_rate_setpoint_deg_s"),
                ("pitch", "pitch_rate_setpoint_deg_s"),
                ("yaw", "yaw_rate_setpoint_deg_s"),
            ] {
                if let Some(radians_per_second) = value(source) {
                    push(target, radians_per_second.to_degrees(), Some("deg/s"));
                }
            }
        }
        "vehicle_local_position" => {
            if let Some(z) = value("z") {
                push("altitude_m", -z, Some("m"));
            }
        }
        "vehicle_local_position_setpoint" => {
            if let Some(z) = value("z") {
                push("altitude_setpoint_m", -z, Some("m"));
            }
        }
        _ => {}
    }

    fields.extend(derived);
}

fn quaternion_to_euler_degrees(w: f64, x: f64, y: f64, z: f64) -> (f64, f64, f64) {
    let roll = (2.0 * (w * x + y * z)).atan2(1.0 - 2.0 * (x * x + y * y));
    let pitch = (2.0 * (w * y - z * x)).clamp(-1.0, 1.0).asin();
    let yaw = (2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z));
    (roll.to_degrees(), pitch.to_degrees(), yaw.to_degrees())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header() -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(ULOG_MAGIC);
        bytes.push(1);
        bytes.extend_from_slice(&123_000_000u64.to_le_bytes());
        bytes
    }

    fn message(msg_type: char, payload: &[u8]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        bytes.push(msg_type as u8);
        bytes.extend_from_slice(payload);
        bytes
    }

    fn add_logged_message(msg_id: u16, multi_id: u8, name: &str) -> Vec<u8> {
        let mut payload = Vec::new();
        payload.push(multi_id);
        payload.extend_from_slice(&msg_id.to_le_bytes());
        payload.extend_from_slice(name.as_bytes());
        message('A', &payload)
    }

    #[test]
    fn parses_basic_ulg_numeric_data() {
        let mut bytes = header();
        bytes.extend_from_slice(&message(
            'F',
            b"vehicle_local_position:uint64_t timestamp;float x;float[3] q;uint8_t _padding0[4];",
        ));
        bytes.extend_from_slice(&add_logged_message(7, 0, "vehicle_local_position"));

        let mut data_payload = Vec::new();
        data_payload.extend_from_slice(&7u16.to_le_bytes());
        data_payload.extend_from_slice(&1_000_000u64.to_le_bytes());
        data_payload.extend_from_slice(&12.5f32.to_le_bytes());
        data_payload.extend_from_slice(&1.0f32.to_le_bytes());
        data_payload.extend_from_slice(&2.0f32.to_le_bytes());
        data_payload.extend_from_slice(&3.0f32.to_le_bytes());
        data_payload.extend_from_slice(&[0, 0, 0, 0]);
        bytes.extend_from_slice(&message('D', &data_payload));

        let mut adapter = UlgAdapter::new();
        let output = adapter.on_rx(&bytes, 0);
        assert!(output.new_channels.iter().any(|channel| {
            channel.channel_key == "vehicle_local_position.x"
                && channel.source_message_name.as_deref() == Some("vehicle_local_position")
                && channel.source_field_key.as_deref() == Some("x")
                && channel.display_name == "x"
        }));
        assert!(output
            .new_channels
            .iter()
            .any(|channel| channel.channel_key == "vehicle_local_position.q.3"));

        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
        assert!(close.output.channel_samples.iter().any(|sample| {
            sample.channel_key == "vehicle_local_position.x"
                && sample.timestamp_ms == 1000
                && (sample.value - 12.5).abs() < f64::EPSILON
        }));
        assert!(close.output.channel_samples.iter().any(|sample| {
            sample.channel_key == "vehicle_local_position.timestamp"
                && (sample.value - 1.0).abs() < f64::EPSILON
        }));
    }

    #[test]
    fn derives_flight_overview_attitude_angles() {
        let half_angle = std::f64::consts::FRAC_PI_4;
        let mut fields = vec![
            ParsedNumericField {
                local_key: "q.1".into(),
                value: half_angle.cos(),
                unit: None,
                timestamp_us: None,
            },
            ParsedNumericField {
                local_key: "q.2".into(),
                value: half_angle.sin(),
                unit: None,
                timestamp_us: None,
            },
            ParsedNumericField {
                local_key: "q.3".into(),
                value: 0.0,
                unit: None,
                timestamp_us: None,
            },
            ParsedNumericField {
                local_key: "q.4".into(),
                value: 0.0,
                unit: None,
                timestamp_us: None,
            },
        ];

        append_flight_overview_fields("vehicle_attitude", &mut fields);

        let roll = fields
            .iter()
            .find(|field| field.local_key == "roll_deg")
            .unwrap();
        assert!((roll.value - 90.0).abs() < 1e-9);
        assert_eq!(roll.unit, Some("deg"));
    }

    #[test]
    fn parses_data_with_omitted_trailing_padding() {
        let mut bytes = header();
        bytes.extend_from_slice(&message(
            'F',
            b"vehicle_thrust_setpoint:uint64_t timestamp;uint64_t timestamp_sample;float xyz[3];uint8_t _padding0[4];",
        ));
        bytes.extend_from_slice(&add_logged_message(9, 0, "vehicle_thrust_setpoint"));

        let mut data_payload = Vec::new();
        data_payload.extend_from_slice(&9u16.to_le_bytes());
        data_payload.extend_from_slice(&2_000_000u64.to_le_bytes());
        data_payload.extend_from_slice(&1_900_000u64.to_le_bytes());
        data_payload.extend_from_slice(&0.1f32.to_le_bytes());
        data_payload.extend_from_slice(&0.2f32.to_le_bytes());
        data_payload.extend_from_slice(&0.3f32.to_le_bytes());
        bytes.extend_from_slice(&message('D', &data_payload));

        let mut adapter = UlgAdapter::new();
        let output = adapter.on_rx(&bytes, 0);
        assert!(output.logs.is_empty());
        assert!(output
            .new_channels
            .iter()
            .any(|channel| channel.channel_key == "vehicle_thrust_setpoint.xyz.3"));

        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
        assert!(close.output.channel_samples.iter().any(|sample| {
            sample.channel_key == "vehicle_thrust_setpoint.xyz.1"
                && sample.timestamp_ms == 2000
                && (sample.value - 0.1).abs() < 1e-6
        }));
    }

    #[test]
    fn exposes_pending_input_when_data_batches_emit_no_new_output() {
        let mut bytes = header();
        bytes.extend_from_slice(&message(
            'F',
            b"vehicle_imu:uint64_t timestamp;float ax;uint8_t _padding0[4];",
        ));
        bytes.extend_from_slice(&add_logged_message(10, 0, "vehicle_imu"));

        for index in 0..1700u64 {
            let mut data_payload = Vec::new();
            data_payload.extend_from_slice(&10u16.to_le_bytes());
            data_payload.extend_from_slice(&(1_000_000 + index * 1000).to_le_bytes());
            data_payload.extend_from_slice(&(index as f32).to_le_bytes());
            bytes.extend_from_slice(&message('D', &data_payload));
        }

        let mut adapter = UlgAdapter::new();
        let first = adapter.on_rx(&bytes, 0);
        assert!(!first.new_channels.is_empty());
        assert!(adapter.has_pending_input());

        let second = adapter.on_rx(&[], 0);
        assert!(second.is_empty());
        assert!(adapter.has_pending_input());

        let third = adapter.on_rx(&[], 0);
        assert!(third.is_empty());
        assert!(!adapter.has_pending_input());

        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
        assert!(close.output.channel_samples.iter().any(|sample| {
            sample.channel_key == "vehicle_imu.ax"
                && sample.timestamp_ms == 1000
                && sample.value == 0.0
        }));
    }

    #[test]
    fn retains_all_samples_without_thinning() {
        let mut bytes = header();
        bytes.extend_from_slice(&message('F', b"high:uint64_t timestamp;float value;"));
        bytes.extend_from_slice(&message('F', b"low:uint64_t timestamp;float value;"));
        bytes.extend_from_slice(&add_logged_message(11, 0, "high"));
        bytes.extend_from_slice(&add_logged_message(12, 0, "low"));

        for index in 0..10_050u64 {
            let mut data_payload = Vec::new();
            data_payload.extend_from_slice(&11u16.to_le_bytes());
            data_payload.extend_from_slice(&(1_000_000 + index * 1000).to_le_bytes());
            data_payload.extend_from_slice(&(index as f32).to_le_bytes());
            bytes.extend_from_slice(&message('D', &data_payload));
        }

        for index in 0..3u64 {
            let mut data_payload = Vec::new();
            data_payload.extend_from_slice(&12u16.to_le_bytes());
            data_payload.extend_from_slice(&(2_000_000 + index * 1000).to_le_bytes());
            data_payload.extend_from_slice(&(index as f32).to_le_bytes());
            bytes.extend_from_slice(&message('D', &data_payload));
        }

        let mut adapter = UlgAdapter::new();
        let _ = adapter.on_rx(&bytes, 0);
        while adapter.has_pending_input() {
            let _ = adapter.on_rx(&[], 0);
        }

        let close = adapter.on_input_closed().unwrap();
        let high_count = close
            .output
            .channel_samples
            .iter()
            .filter(|sample| sample.channel_key == "high.value")
            .count();
        let low_count = close
            .output
            .channel_samples
            .iter()
            .filter(|sample| sample.channel_key == "low.value")
            .count();

        assert_eq!(high_count, 10_050);
        assert_eq!(low_count, 3);
    }

    #[test]
    fn rejects_bad_magic() {
        let mut adapter = UlgAdapter::new();
        let output = adapter.on_rx(b"not-a-valid-ulg-header", 0);
        assert!(output
            .logs
            .iter()
            .any(|entry| entry.message.contains("ULG header rejected")));
        assert!(adapter.on_input_closed().is_err());
    }

    #[test]
    fn parses_array_suffix_on_type_or_name() {
        let type_array = parse_field_def("float[3] xyz").unwrap();
        assert_eq!(type_array.type_name, "float");
        assert_eq!(type_array.name, "xyz");
        assert_eq!(type_array.array_len, 3);

        let name_array = parse_field_def("uint8_t _padding0[4]").unwrap();
        assert_eq!(name_array.type_name, "uint8_t");
        assert_eq!(name_array.name, "_padding0");
        assert_eq!(name_array.array_len, 4);

        assert!(parse_field_def("uint8_t[3] bad[4]").is_none());
    }
}
