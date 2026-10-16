mod flight;
mod schema;
use flight::append_flight_overview_fields;
use schema::{parse_field_def, FormatParseContext, ParsedNumericField, UlgFormatDef};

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

#[derive(Debug, Clone)]
struct UlgSubscription {
    multi_id: u8,
    message_name: String,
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
    sample_counts: HashMap<String, usize>,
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
            sample_counts: HashMap::new(),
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
        let mut context = FormatParseContext {
            data,
            visiting: &mut visiting,
            fields: &mut fields,
        };
        let consumed = match self.parse_format_values(&format, 0, "", &mut context, true) {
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

            self.record_channel(output, &message_key, channel_key, &field, timestamp_ms);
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
        channel_key: String,
        field: &ParsedNumericField,
        timestamp_ms: u64,
    ) {
        if self.known_channels.insert(channel_key.clone()) {
            output.new_channels.push(ChannelDescriptor {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                channel_key: channel_key.clone(),
                display_name: field.local_key.clone(),
                unit: field.unit.map(str::to_string),
                source_message_name: Some(message_name.to_string()),
                source_field_key: Some(field.local_key.clone()),
                tags: Some(vec!["ulg".into()]),
            });
        }

        *self.sample_counts.entry(channel_key.clone()).or_default() += 1;
        output.channel_samples.push(ChannelSample {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms,
            channel_key,
            value: field.value,
        });
    }

    fn retained_sample_count(&self) -> usize {
        self.sample_counts.values().sum()
    }
    fn retained_samples_per_channel(&self) -> usize {
        self.sample_counts.values().copied().max().unwrap_or(0)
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
    fn retained_memory_bytes(&self) -> usize {
        self.buf.capacity()
            + self
                .known_channels
                .iter()
                .map(|key| 256 + key.capacity() * 2)
                .sum::<usize>()
            + self
                .latest_messages
                .values()
                .map(super::memory::message_bytes)
                .sum::<usize>()
            + self
                .formats
                .iter()
                .map(|(name, format)| {
                    128 + name.capacity()
                        + format
                            .fields
                            .iter()
                            .map(|field| 128 + field.name.capacity() + field.type_name.capacity())
                            .sum::<usize>()
                })
                .sum::<usize>()
            + self
                .subscriptions
                .values()
                .map(|value| 128 + value.message_name.capacity())
                .sum::<usize>()
    }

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

fn message_key(message_name: &str, multi_id: u8) -> String {
    if multi_id == 0 {
        message_name.to_string()
    } else {
        format!("{}#{}", message_name, multi_id)
    }
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/ulg.rs"]
mod tests;
