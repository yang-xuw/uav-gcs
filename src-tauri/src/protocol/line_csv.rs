use std::collections::HashSet;

use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
};

const MAX_BUFFERED_BYTES: usize = 65536;
const RETAINED_OVERFLOW_BYTES: usize = 4096;

/// Parses newline-delimited frames like `pos: 10, 1.012, -1.013\n`.
///
/// The first value is an integer millisecond timestamp exported as
/// `<message>.time` in seconds. Remaining values are exported as
/// `<message>.1`, `<message>.2`, ...
pub struct LineCsvAdapter {
    buf: Vec<u8>,
    known_channels: HashSet<String>,
}

impl LineCsvAdapter {
    pub fn new() -> Self {
        Self {
            buf: Vec::with_capacity(1024),
            known_channels: HashSet::new(),
        }
    }

    fn push_warning(output: &mut ProtocolOutput, timestamp_ms: u64, message: String) {
        output.logs.push(SessionLogEntry {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms,
            level: LogLevel::Warn,
            message,
        });
    }

    fn push_channel(
        &mut self,
        output: &mut ProtocolOutput,
        timestamp_ms: u64,
        message_name: &str,
        channel_key: String,
        value: f64,
        unit: Option<&str>,
    ) {
        output.channel_samples.push(ChannelSample {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            timestamp_ms: timestamp_ms as f64,
            channel_key: channel_key.clone(),
            value,
        });

        if self.known_channels.insert(channel_key.clone()) {
            output.new_channels.push(ChannelDescriptor {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                channel_key: channel_key.clone(),
                display_name: channel_key.clone(),
                unit: unit.map(str::to_string),
                source_message_name: Some(message_name.to_string()),
                source_field_key: Some(channel_key),
                tags: None,
            });
        }
    }

    fn parse_line_into(&mut self, line: &str, timestamp_ms: u64, output: &mut ProtocolOutput) {
        let line = line.trim();
        if line.is_empty() {
            return;
        }

        let Some((message_name, values_text)) = line.split_once(':') else {
            Self::push_warning(
                output,
                timestamp_ms,
                format!("Line CSV frame missing ':' separator: {}", line),
            );
            return;
        };

        let message_name = message_name.trim();
        if message_name.is_empty() {
            Self::push_warning(
                output,
                timestamp_ms,
                format!("Line CSV frame has empty message name: {}", line),
            );
            return;
        }

        let mut value_parts = values_text.split(',').map(str::trim);
        let Some(time_text) = value_parts.next() else {
            Self::push_warning(
                output,
                timestamp_ms,
                format!("Line CSV frame missing timestamp value: {}", line),
            );
            return;
        };

        let frame_time_ms = match time_text.parse::<u64>() {
            Ok(value) => value,
            Err(_) => {
                Self::push_warning(
                    output,
                    timestamp_ms,
                    format!(
                        "Line CSV frame timestamp must be an integer millisecond value: {}",
                        line
                    ),
                );
                return;
            }
        };

        let mut values = Vec::new();
        for value_text in value_parts {
            match value_text.parse::<f64>() {
                Ok(value) if value.is_finite() => values.push(value),
                _ => {
                    Self::push_warning(
                        output,
                        timestamp_ms,
                        format!(
                            "Line CSV frame contains non-finite or non-numeric value: {}",
                            line
                        ),
                    );
                    return;
                }
            }
        }

        let mut fields = Vec::with_capacity(values.len() + 1);
        let time_key = format!("{}.time", message_name);
        let time_seconds = frame_time_ms as f64 / 1000.0;
        fields.push(DecodedField::Number {
            key: time_key.clone(),
            value: time_seconds,
            unit: Some("s".into()),
        });
        self.push_channel(
            output,
            timestamp_ms,
            message_name,
            time_key,
            time_seconds,
            Some("s"),
        );

        for (index, value) in values.into_iter().enumerate() {
            let channel_key = format!("{}.{}", message_name, index + 1);
            fields.push(DecodedField::Number {
                key: channel_key.clone(),
                value,
                unit: None,
            });
            self.push_channel(output, timestamp_ms, message_name, channel_key, value, None);
        }

        output.decoded_messages.push(DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: message_name.to_string(),
            message_name: message_name.to_string(),
            timestamp_ms,
            fields,
            meta: None,
        });
    }
}

impl ProtocolAdapter for LineCsvAdapter {
    fn retained_memory_bytes(&self) -> usize {
        self.buf.capacity()
            + self
                .known_channels
                .iter()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
    }
    fn on_rx(&mut self, bytes: &[u8], timestamp_ms: u64) -> ProtocolOutput {
        self.buf.extend_from_slice(bytes);
        let mut output = ProtocolOutput::new();

        while let Some(newline_index) = self.buf.iter().position(|byte| *byte == b'\n') {
            let line_bytes = self.buf.drain(..=newline_index).collect::<Vec<_>>();
            let line_without_newline = &line_bytes[..line_bytes.len().saturating_sub(1)];
            match std::str::from_utf8(line_without_newline) {
                Ok(line) => self.parse_line_into(line, timestamp_ms, &mut output),
                Err(_) => Self::push_warning(
                    &mut output,
                    timestamp_ms,
                    "Line CSV frame is not valid UTF-8".into(),
                ),
            }
        }

        if self.buf.len() > MAX_BUFFERED_BYTES {
            let dropped = self.buf.len().saturating_sub(RETAINED_OVERFLOW_BYTES);
            self.buf.drain(..dropped);
            Self::push_warning(
                &mut output,
                timestamp_ms,
                format!(
                    "Line CSV parser buffer exceeded {} bytes without a newline; discarded oldest {} bytes and retained latest {} bytes",
                    MAX_BUFFERED_BYTES,
                    dropped,
                    self.buf.len()
                ),
            );
        }

        output
    }

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        Err("Line CSV parser does not support protocol commands".into())
    }
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/line_csv.rs"]
mod tests;
