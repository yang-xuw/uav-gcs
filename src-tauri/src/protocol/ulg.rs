mod flight;
mod layout;
mod messages;
mod schema;
use super::message_history::MessageHistoryIndex;
use flight::append_flight_overview_fields;
use layout::UlgLayout;
use messages::{decode_data_message, note_message_history, UlgDecodeContext};
use schema::{parse_field_def, FormatParseContext, ParsedNumericField, UlgFormatDef};

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;

use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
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

/// The latest record of a message, decoded again for the end-of-file summary.
struct LatestRecord {
    /// Data records seen before it; a larger value is a later record.
    sequence: u64,
    /// The `history_contexts` entry that decodes it.
    context: usize,
    msg_id: u16,
    payload: Vec<u8>,
}

/// Decoding state of one subscription for the active formats. A large log has
/// millions of records, so each one only reads its values and appends them.
struct SubscriptionDecoder {
    /// `None` when the format cannot be resolved; the exact decoder reports why.
    layout: Option<UlgLayout>,
    /// Per layout channel: whether it has been announced, and its sample count.
    announced: Vec<bool>,
    counts: Vec<usize>,
    /// The parser batch whose sample series `slots` index.
    slots_batch: u64,
    slots: Vec<usize>,
    values: Vec<f64>,
    latest: Option<LatestRecord>,
}

impl SubscriptionDecoder {
    fn new(formats: &HashMap<String, UlgFormatDef>, subscription: &UlgSubscription) -> Self {
        let layout = UlgLayout::new(formats, subscription);
        let channels = layout.as_ref().map_or(0, |layout| layout.channels.len());
        Self {
            layout,
            announced: vec![false; channels],
            counts: vec![0; channels],
            slots_batch: 0,
            slots: Vec::new(),
            values: Vec::new(),
            latest: None,
        }
    }

    fn memory_bytes(&self) -> usize {
        128 + self.layout.as_ref().map_or(0, UlgLayout::memory_bytes)
            + self.announced.capacity()
            + (self.counts.capacity() + self.slots.capacity() + self.values.capacity()) * 8
            + self
                .latest
                .as_ref()
                .map_or(0, |latest| 64 + latest.payload.capacity())
    }
}

pub struct UlgAdapter {
    state: UlgState,
    buf: Vec<u8>,
    formats: Arc<HashMap<String, UlgFormatDef>>,
    subscriptions: Arc<HashMap<u16, UlgSubscription>>,
    decoders: HashMap<u16, SubscriptionDecoder>,
    /// Latest records and sample counts that active decoders do not hold.
    retired_latest: HashMap<String, LatestRecord>,
    retired_counts: HashMap<String, usize>,
    /// Counts `on_rx` calls; each returns a new set of sample series.
    batch: u64,
    known_channels: HashSet<String>,
    buf_file_offset: u64,
    history: MessageHistoryIndex,
    history_contexts: Vec<UlgDecodeContext>,
    data_messages_seen: u64,
    messages_seen: u64,
    completeness: InputCompleteness,
    start_timestamp_us: u64,
    warned_unknown_msg_ids: HashSet<u16>,
}

impl UlgAdapter {
    pub fn new() -> Self {
        Self {
            state: UlgState::ReadingHeader,
            buf: Vec::with_capacity(65536),
            formats: Arc::new(HashMap::new()),
            subscriptions: Arc::new(HashMap::new()),
            decoders: HashMap::new(),
            retired_latest: HashMap::new(),
            retired_counts: HashMap::new(),
            batch: 0,
            known_channels: HashSet::new(),
            buf_file_offset: 0,
            history: MessageHistoryIndex::default(),
            history_contexts: Vec::new(),
            data_messages_seen: 0,
            messages_seen: 0,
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

        Arc::make_mut(&mut self.formats).insert(message_name.to_string(), UlgFormatDef { fields });
        let msg_ids = self.decoders.keys().copied().collect::<Vec<_>>();
        for msg_id in msg_ids {
            self.retire_decoder(msg_id);
        }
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

        Arc::make_mut(&mut self.subscriptions).insert(
            msg_id,
            UlgSubscription {
                multi_id,
                message_name,
            },
        );
        self.retire_decoder(msg_id);
    }

    fn parse_remove_logged_message(&mut self, payload: &[u8]) {
        if payload.len() >= 2 {
            let msg_id = u16::from_le_bytes([payload[0], payload[1]]);
            Arc::make_mut(&mut self.subscriptions).remove(&msg_id);
            self.retire_decoder(msg_id);
        }
    }

    /// Keeps a replaced decoder's latest record and sample counts for the summary.
    fn retire_decoder(&mut self, msg_id: u16) {
        let Some(decoder) = self.decoders.remove(&msg_id) else {
            return;
        };
        if let Some(layout) = &decoder.layout {
            for (channel, count) in layout.channels.iter().zip(decoder.counts) {
                if count > 0 {
                    *self
                        .retired_counts
                        .entry(channel.channel_key.clone())
                        .or_default() += count;
                }
            }
        }
        if let Some(latest) = decoder.latest {
            self.retire_latest(latest);
        }
    }

    fn retire_latest(&mut self, latest: LatestRecord) {
        let Some(key) = self.latest_message_key(&latest) else {
            return;
        };
        if self
            .retired_latest
            .get(&key)
            .map_or(true, |retired| retired.sequence < latest.sequence)
        {
            self.retired_latest.insert(key, latest);
        }
    }

    fn latest_message_key(&self, latest: &LatestRecord) -> Option<String> {
        let subscription = self.history_contexts[latest.context]
            .subscriptions
            .get(&latest.msg_id)?;
        Some(message_key(
            &subscription.message_name,
            subscription.multi_id,
        ))
    }

    fn parse_data_message(
        &mut self,
        payload: &[u8],
        file_offset: u64,
        output: &mut ProtocolOutput,
    ) {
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
        let Some(subscription) = self.subscriptions.get(&msg_id) else {
            if self.warned_unknown_msg_ids.insert(msg_id) {
                Self::push_log(
                    output,
                    LogLevel::Warn,
                    format!("ULG data references unknown subscription id {}", msg_id),
                );
            }
            return;
        };
        let decoder = self
            .decoders
            .entry(msg_id)
            .or_insert_with(|| SubscriptionDecoder::new(&self.formats, subscription));
        let data = &payload[2..];
        let Some((layout, time_us)) = decoder.layout.as_ref().and_then(|layout| {
            let time_us = layout.decode(data, &mut decoder.values)?;
            Some((layout, time_us))
        }) else {
            self.parse_data_message_exactly(msg_id, data, file_offset, output);
            return;
        };

        let timestamp_us = time_us.unwrap_or(self.start_timestamp_us);
        self.data_messages_seen = self.data_messages_seen.saturating_add(1);
        note_message_history(
            &mut self.history,
            &mut self.history_contexts,
            &self.formats,
            &self.subscriptions,
            &layout.message_key,
            timestamp_us,
            file_offset,
        );
        let latest = decoder.latest.get_or_insert_with(|| LatestRecord {
            sequence: 0,
            context: 0,
            msg_id,
            payload: Vec::new(),
        });
        latest.sequence = self.data_messages_seen;
        latest.context = self.history_contexts.len() - 1;
        latest.payload.clear();
        latest.payload.extend_from_slice(data);

        if decoder.slots_batch != self.batch {
            decoder.slots_batch = self.batch;
            decoder.slots.clear();
            decoder.slots.extend(
                layout
                    .channels
                    .iter()
                    .map(|channel| output.channel_samples.slot(&channel.channel_key)),
            );
        }
        let timestamp_ms = timestamp_us as f64 / 1000.0;
        let mut publish = |channel: usize, value: f64| {
            if !decoder.announced[channel] {
                decoder.announced[channel] = true;
                let channel = &layout.channels[channel];
                if self.known_channels.insert(channel.channel_key.clone()) {
                    output.new_channels.push(ulg_channel_descriptor(
                        &layout.message_key,
                        &channel.channel_key,
                        &channel.local_key,
                        channel.unit,
                    ));
                }
            }
            decoder.counts[channel] += 1;
            output
                .channel_samples
                .push_to(decoder.slots[channel], timestamp_ms, value);
        };
        for (channel, &value) in decoder.values.iter().enumerate() {
            publish(channel, value);
        }
        layout
            .derivations
            .evaluate(&decoder.values, |channel, value| {
                publish(layout.leaf_count() + channel, value)
            });
    }

    /// Decodes a record that its subscription's layout cannot read. The exact
    /// decoder reports why, such as a truncated record or an unknown nested type.
    fn parse_data_message_exactly(
        &mut self,
        msg_id: u16,
        data: &[u8],
        file_offset: u64,
        output: &mut ProtocolOutput,
    ) {
        let subscription = &self.subscriptions[&msg_id];
        let decoded =
            match decode_data_message(&self.formats, subscription, data, self.start_timestamp_us) {
                Ok(decoded) => decoded,
                Err(error) => {
                    Self::push_log(
                        output,
                        LogLevel::Warn,
                        format!(
                            "Failed to parse ULG data for {}: {error}",
                            subscription.message_name
                        ),
                    );
                    self.completeness = InputCompleteness::Partial;
                    return;
                }
            };
        self.data_messages_seen = self.data_messages_seen.saturating_add(1);
        let message_key = &decoded.message.message_key;
        note_message_history(
            &mut self.history,
            &mut self.history_contexts,
            &self.formats,
            &self.subscriptions,
            message_key,
            decoded.timestamp_us,
            file_offset,
        );
        let timestamp_ms = decoded.timestamp_us as f64 / 1000.0;
        for field in decoded.numbers {
            let channel_key = format!("{message_key}.{}", field.local_key);
            if self.known_channels.insert(channel_key.clone()) {
                output.new_channels.push(ulg_channel_descriptor(
                    message_key,
                    &channel_key,
                    &field.local_key,
                    field.unit,
                ));
            }
            output
                .channel_samples
                .push(&channel_key, timestamp_ms, field.value);
            *self.retired_counts.entry(channel_key).or_default() += 1;
        }
        let latest = LatestRecord {
            sequence: self.data_messages_seen,
            context: self.history_contexts.len() - 1,
            msg_id,
            payload: data.to_vec(),
        };
        if let Some(decoder) = self.decoders.get_mut(&msg_id) {
            decoder.latest = Some(latest);
        }
    }

    /// Per channel key, samples published so far.
    fn sample_counts(&self) -> HashMap<&str, usize> {
        let mut counts = self
            .retired_counts
            .iter()
            .map(|(key, count)| (key.as_str(), *count))
            .collect::<HashMap<_, _>>();
        for decoder in self.decoders.values() {
            let Some(layout) = &decoder.layout else {
                continue;
            };
            for (channel, &count) in layout.channels.iter().zip(&decoder.counts) {
                if count > 0 {
                    *counts.entry(&channel.channel_key).or_default() += count;
                }
            }
        }
        counts
    }

    /// The latest record of each message key, decoded for the end-of-file summary.
    fn latest_messages(&self) -> Vec<DecodedMessage> {
        let mut latest = HashMap::<String, &LatestRecord>::new();
        for record in self.retired_latest.values().chain(
            self.decoders
                .values()
                .filter_map(|decoder| decoder.latest.as_ref()),
        ) {
            let Some(key) = self.latest_message_key(record) else {
                continue;
            };
            if latest
                .get(&key)
                .map_or(true, |current| current.sequence < record.sequence)
            {
                latest.insert(key, record);
            }
        }
        let mut messages = latest
            .into_values()
            .filter_map(|record| {
                let context = &self.history_contexts[record.context];
                let subscription = context.subscriptions.get(&record.msg_id)?;
                decode_data_message(
                    &context.formats,
                    subscription,
                    &record.payload,
                    self.start_timestamp_us,
                )
                .ok()
                .map(|decoded| decoded.message)
            })
            .collect::<Vec<_>>();
        messages.sort_by(|a, b| a.message_key.cmp(&b.message_key));
        messages
    }

    /// Parses the message at `offset` of `buf` into `output` and returns the
    /// offset after it.
    fn try_parse_message(
        &mut self,
        buf: &[u8],
        offset: usize,
        output: &mut ProtocolOutput,
    ) -> Option<usize> {
        if buf.len().saturating_sub(offset) < MESSAGE_HEADER_SIZE {
            return None;
        }

        let msg_size = u16::from_le_bytes([buf[offset], buf[offset + 1]]) as usize;
        let msg_type = buf[offset + 2] as char;
        let payload_start = offset + MESSAGE_HEADER_SIZE;
        let payload_end = payload_start + msg_size;
        if payload_end > buf.len() {
            return None;
        }
        let payload = &buf[payload_start..payload_end];

        match msg_type {
            'F' => self.parse_format_message(payload, output),
            'A' => self.parse_add_logged_message(payload, output),
            'R' => self.parse_remove_logged_message(payload),
            'D' => self.parse_data_message(payload, self.buf_file_offset + offset as u64, output),
            'O' => Self::push_log(
                output,
                LogLevel::Warn,
                "ULG dropout message present in log".into(),
            ),
            _ => {}
        }

        self.messages_seen = self.messages_seen.saturating_add(1);
        Some(payload_end)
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
                .decoders
                .values()
                .map(SubscriptionDecoder::memory_bytes)
                .sum::<usize>()
            + self
                .retired_latest
                .iter()
                .map(|(key, latest)| 128 + key.capacity() + latest.payload.capacity())
                .sum::<usize>()
            + self
                .retired_counts
                .keys()
                .map(|key| 128 + key.capacity())
                .sum::<usize>()
            + self.history.memory_bytes()
            + self.history_context_memory_bytes()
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
                    self.buf_file_offset += HEADER_SIZE as u64;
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

        self.batch += 1;
        let mut output = ProtocolOutput::new();
        let mut offset = 0usize;
        let mut batch_messages = 0usize;
        // Message handlers read their payload from the buffer while updating parser state.
        let buf = std::mem::take(&mut self.buf);
        while batch_messages < MAX_MESSAGES_PER_ON_RX {
            let Some(next_offset) = self.try_parse_message(&buf, offset, &mut output) else {
                break;
            };
            offset = next_offset;
            batch_messages += 1;
        }
        self.buf = buf;

        if offset > 0 {
            self.buf.drain(..offset);
            self.buf_file_offset += offset as u64;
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
            self.buf_file_offset += self.buf.len() as u64;
            self.buf.clear();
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
                self.history.finalize();
                let counts = self.sample_counts();
                let retained_samples = counts.values().sum::<usize>();
                let samples_per_channel = counts.values().copied().max().unwrap_or(0);
                let mut latest = self.latest_messages();
                for message in &mut latest {
                    message.meta = Some(serde_json::json!({
                        "recordCount": self.history.count(&message.message_key),
                        "ulgMessages": self.messages_seen,
                        "ulgDataMessages": self.data_messages_seen,
                        "retainedSamples": retained_samples,
                        "samplesPerChannel": samples_per_channel,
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
                            self.messages_seen, self.data_messages_seen, retained_samples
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

fn ulg_channel_descriptor(
    message_key: &str,
    channel_key: &str,
    local_key: &str,
    unit: Option<&str>,
) -> ChannelDescriptor {
    ChannelDescriptor {
        session_id: String::new(),
        peer_id: None,
        peer_addr: None,
        channel_key: channel_key.to_string(),
        display_name: local_key.to_string(),
        unit: unit.map(str::to_string),
        source_message_name: Some(message_key.to_string()),
        source_field_key: Some(local_key.to_string()),
        tags: Some(vec!["ulg".into()]),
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
