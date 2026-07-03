use crate::protocol::{
    InputCloseOutput, InputCompleteness, ProtocolAdapter, ProtocolOutput, ProtocolTxRequest,
};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, LogLevel, SessionLogEntry,
};
use std::collections::{HashMap, HashSet};

// ---------------------------------------------------------------------------
// HLOG protocol adapter — parses .hlog binary log files
// ---------------------------------------------------------------------------

/// Magic bytes at the start of every valid HLOG file.
const HLOG_MAGIC: &[u8; 4] = b"HLOG";
const HEADER_SIZE: usize = 32;
const RECORD_HEADER_SIZE: usize = 8;
const FLIGHT_SAMPLE_PAYLOAD_SIZE: usize = 312;
const FLIGHT_SAMPLE_FIELD_COUNT: usize = 84;
const MAX_HLOG_SAMPLES_PER_CHANNEL: usize = 5000;

/// Maximum number of records to parse per `on_rx` call.
/// Limits the size of each ProtocolOutput batch so that Tauri event JSON
/// serialisation stays within a reasonable memory ceiling.
const MAX_RECORDS_PER_ON_RX: usize = 400;

#[derive(Debug, Clone, Copy)]
struct HlogSamplePoint {
    timestamp_ms: u64,
    value: f64,
}

/// Flight-sample field layout: each entry is (name, kind) where kind is
/// "float3", "float4", "float16", or "uint8". Parsed in declaration order.
const FLIGHT_SAMPLE_LAYOUT: &[(&str, &str)] = &[
    ("desired_pos", "float3"),
    ("desired_vel", "float3"),
    ("desired_acc", "float3"),
    ("desired_quat", "float4"),
    ("desired_euler", "float3"),
    ("desired_angular_vel", "float3"),
    ("desired_thrust", "float3"),
    ("desired_torque", "float3"),
    ("state_pos", "float3"),
    ("state_vel", "float3"),
    ("state_acc", "float3"),
    ("state_quat", "float4"),
    ("state_euler", "float3"),
    ("state_angular_vel", "float3"),
    ("imu_acc", "float3"),
    ("imu_gyro", "float3"),
    ("motors", "float4"),
    ("actuator_servos", "float3"),
    ("servo_angles", "float3"),
    ("rc_input", "float16"),
    ("rc_mode", "uint8"),
    ("actuate_mode", "uint8"),
    ("trajectory", "uint8"),
    ("arm", "uint8"),
    ("kill", "uint8"),
    ("signal_lost", "uint8"),
    ("link_quality", "uint8"),
    ("reserved", "uint8"),
];

fn indexed_field_key(name: &str, index: usize) -> String {
    format!("{}.{}", name, index + 1)
}

fn source_message_name(field_key: &str) -> &str {
    field_key
        .split_once('.')
        .map_or(field_key, |(message, _)| message)
}

/// Validate that the layout sums to 312 bytes.
#[cfg(test)]
fn layout_total_bytes() -> usize {
    FLIGHT_SAMPLE_LAYOUT
        .iter()
        .map(|(_, kind)| match *kind {
            "float3" => 12,
            "float4" => 16,
            "float16" => 64,
            "uint8" => 1,
            _ => 0,
        })
        .sum()
}

#[test]
fn flight_sample_layout_is_312_bytes() {
    assert_eq!(layout_total_bytes(), FLIGHT_SAMPLE_PAYLOAD_SIZE);
}

// ---------------------------------------------------------------------------
// Parser state
// ---------------------------------------------------------------------------

enum HlogState {
    /// Reading the 32-byte header.
    ReadingHeader,
    /// Header valid, parsing records.
    Records,
    /// Header invalid — all further input ignored.
    Failed(String),
}

pub struct HlogAdapter {
    state: HlogState,
    /// Accumulated unparsed bytes.
    buf: Vec<u8>,
    /// Known channel keys (for dedup).
    known_channels: HashSet<String>,
    /// Retained plot samples, decimated as large files are parsed.
    sample_buffers: HashMap<String, Vec<HlogSamplePoint>>,
    /// Current record stride for retained plot samples.
    sample_stride: u64,
    /// Number of flight sample records seen.
    flight_samples_seen: u64,
    /// Latest flight sample decoded message, emitted at EOF.
    latest_flight_sample: Option<DecodedMessage>,
    /// True once we've emitted the schema channel descriptor.
    schema_emitted: bool,
    /// Completeness tracking: becomes Partial on first truncation.
    completeness: InputCompleteness,
    /// Number of valid records parsed.
    records_parsed: u64,
}

impl HlogAdapter {
    pub fn new() -> Self {
        Self {
            state: HlogState::ReadingHeader,
            buf: Vec::with_capacity(65536),
            known_channels: HashSet::new(),
            sample_buffers: HashMap::new(),
            sample_stride: 1,
            flight_samples_seen: 0,
            latest_flight_sample: None,
            schema_emitted: false,
            completeness: InputCompleteness::Complete,
            records_parsed: 0,
        }
    }

    /// Try to parse the header from the buffer. Returns Ok(()) if valid,
    /// or Err(reason) if invalid.
    fn try_parse_header(buf: &[u8]) -> Result<(), String> {
        debug_assert!(buf.len() >= HEADER_SIZE);
        if &buf[0..4] != HLOG_MAGIC {
            return Err("Invalid HLOG magic bytes".into());
        }
        let version = u16::from_le_bytes([buf[4], buf[5]]);
        if version != 1 {
            return Err(format!("Unsupported HLOG version: {}", version));
        }
        let header_size = u16::from_le_bytes([buf[6], buf[7]]);
        if header_size as usize != HEADER_SIZE {
            return Err(format!("Unexpected HLOG header_size: {}", header_size));
        }
        let record_header_size = u32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]);
        if record_header_size as usize != RECORD_HEADER_SIZE {
            return Err(format!(
                "Unexpected HLOG record_header_size: {}",
                record_header_size
            ));
        }
        Ok(())
    }

    /// Parse one record from the buffer at `offset`. Returns None if not
    /// enough data. On success, returns (record_output, new_offset).
    /// On unrecoverable error for this record, returns (output_with_log, offset_past_record).
    fn try_parse_record(&mut self, offset: usize) -> Option<(ProtocolOutput, usize)> {
        let remaining = self.buf.len() - offset;
        if remaining < RECORD_HEADER_SIZE {
            // Not enough data for record header — partial at tail.
            return None;
        }

        let rec_type = u16::from_le_bytes([self.buf[offset], self.buf[offset + 1]]);
        let length = u16::from_le_bytes([self.buf[offset + 2], self.buf[offset + 3]]) as usize;
        let time_ms = u32::from_le_bytes([
            self.buf[offset + 4],
            self.buf[offset + 5],
            self.buf[offset + 6],
            self.buf[offset + 7],
        ]);

        let payload_start = offset + RECORD_HEADER_SIZE;
        let payload_end = payload_start + length;

        if payload_end > self.buf.len() {
            // Payload truncated.
            return None;
        }

        let new_offset = payload_end;

        match rec_type {
            1 => {
                // Schema record.
                let schema_text = String::from_utf8_lossy(&self.buf[payload_start..payload_end])
                    .trim_end_matches('\0')
                    .to_string();
                let msg = DecodedMessage {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    message_key: "hlog.schema".into(),
                    message_name: "hlog.schema".into(),
                    timestamp_ms: time_ms as u64,
                    fields: vec![DecodedField::String {
                        key: "schema".into(),
                        value: schema_text,
                    }],
                    meta: None,
                };
                self.records_parsed += 1;
                Some((
                    ProtocolOutput {
                        decoded_messages: vec![msg],
                        ..ProtocolOutput::new()
                    },
                    new_offset,
                ))
            }
            10 => {
                // Flight sample record.
                if length != FLIGHT_SAMPLE_PAYLOAD_SIZE {
                    self.completeness = InputCompleteness::Partial;
                    let log = SessionLogEntry {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: time_ms as u64,
                        level: LogLevel::Warn,
                        message: format!(
                            "Flight sample at record {} has unexpected length {} (expected {}), stopping parse",
                            self.records_parsed, length, FLIGHT_SAMPLE_PAYLOAD_SIZE
                        ),
                    };
                    return Some((
                        ProtocolOutput {
                            logs: vec![log],
                            ..ProtocolOutput::new()
                        },
                        new_offset,
                    ));
                }
                // Copy payload to a fixed stack buffer to avoid borrowing
                // self.buf while calling &mut self and avoid per-record heap allocation.
                let mut payload_copy = [0u8; FLIGHT_SAMPLE_PAYLOAD_SIZE];
                payload_copy.copy_from_slice(&self.buf[payload_start..payload_end]);
                match self.parse_flight_sample(&payload_copy, time_ms) {
                    Ok(output) => {
                        self.records_parsed += 1;
                        Some((output, new_offset))
                    }
                    Err(e) => {
                        self.completeness = InputCompleteness::Partial;
                        let log = SessionLogEntry {
                            session_id: String::new(),
                            peer_id: None,
                            peer_addr: None,
                            timestamp_ms: time_ms as u64,
                            level: LogLevel::Warn,
                            message: format!("Failed to parse flight sample: {}", e),
                        };
                        Some((
                            ProtocolOutput {
                                logs: vec![log],
                                ..ProtocolOutput::new()
                            },
                            new_offset,
                        ))
                    }
                }
            }
            _ => {
                // Unknown record type — skip if payload is in bounds.
                if payload_end > self.buf.len() {
                    return None;
                }
                // Emit nothing for unknown types, just advance.
                self.records_parsed += 1;
                Some((ProtocolOutput::new(), new_offset))
            }
        }
    }

    fn record_numeric_field(
        &mut self,
        fields: &mut Vec<DecodedField>,
        new_channels: &mut Vec<ChannelDescriptor>,
        key: String,
        value: f64,
        timestamp_ms: u64,
        retain_sample: bool,
    ) {
        fields.push(DecodedField::Number {
            key: key.clone(),
            value,
            unit: None,
        });

        if self.known_channels.insert(key.clone()) {
            let message_name = source_message_name(&key).to_string();
            new_channels.push(ChannelDescriptor {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                channel_key: key.clone(),
                display_name: key.clone(),
                unit: None,
                source_message_name: Some(message_name),
                source_field_key: Some(key.clone()),
                tags: None,
            });
        }

        if retain_sample {
            self.sample_buffers
                .entry(key)
                .or_default()
                .push(HlogSamplePoint {
                    timestamp_ms,
                    value,
                });
        }
    }

    fn thin_sample_buffers(&mut self) {
        let over_limit = self
            .sample_buffers
            .values()
            .any(|samples| samples.len() > MAX_HLOG_SAMPLES_PER_CHANNEL);
        if !over_limit {
            return;
        }

        self.sample_stride = self.sample_stride.saturating_mul(2).max(2);
        for samples in self.sample_buffers.values_mut() {
            let mut index = 0usize;
            samples.retain(|_| {
                let keep = index % 2 == 0;
                index += 1;
                keep
            });
        }
    }

    fn retained_samples_per_channel(&self) -> usize {
        self.sample_buffers
            .values()
            .map(Vec::len)
            .max()
            .unwrap_or(0)
    }

    fn build_retained_sample_output(&self) -> Vec<ChannelSample> {
        let total_len = self.sample_buffers.values().map(Vec::len).sum::<usize>();
        let mut samples = Vec::with_capacity(total_len);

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

    /// Parse a 312-byte flight_sample payload.
    fn parse_flight_sample(
        &mut self,
        payload: &[u8],
        time_ms: u32,
    ) -> Result<ProtocolOutput, String> {
        debug_assert_eq!(payload.len(), FLIGHT_SAMPLE_PAYLOAD_SIZE);

        let timestamp_ms = time_ms as u64;
        let sample_index = self.flight_samples_seen;
        let retain_sample = sample_index % self.sample_stride == 0;
        let mut fields: Vec<DecodedField> = Vec::with_capacity(FLIGHT_SAMPLE_FIELD_COUNT);
        let mut new_channels = Vec::new();
        let mut pos: usize = 0;

        for (name, kind) in FLIGHT_SAMPLE_LAYOUT {
            match *kind {
                "float3" => {
                    for i in 0..3 {
                        let val = read_f32_le(payload, pos)?;
                        self.record_numeric_field(
                            &mut fields,
                            &mut new_channels,
                            indexed_field_key(name, i),
                            val as f64,
                            timestamp_ms,
                            retain_sample,
                        );
                        pos += 4;
                    }
                }
                "float4" => {
                    for i in 0..4 {
                        let val = read_f32_le(payload, pos)?;
                        self.record_numeric_field(
                            &mut fields,
                            &mut new_channels,
                            indexed_field_key(name, i),
                            val as f64,
                            timestamp_ms,
                            retain_sample,
                        );
                        pos += 4;
                    }
                }
                "float16" => {
                    for i in 0..16 {
                        let val = read_f32_le(payload, pos)?;
                        self.record_numeric_field(
                            &mut fields,
                            &mut new_channels,
                            indexed_field_key(name, i),
                            val as f64,
                            timestamp_ms,
                            retain_sample,
                        );
                        pos += 4;
                    }
                }
                "uint8" => {
                    if pos >= payload.len() {
                        return Err(format!("Unexpected end of payload at field {}", name));
                    }
                    let val = payload[pos];
                    self.record_numeric_field(
                        &mut fields,
                        &mut new_channels,
                        name.to_string(),
                        val as f64,
                        timestamp_ms,
                        retain_sample,
                    );
                    pos += 1;
                }
                _ => unreachable!(),
            }
        }

        self.flight_samples_seen += 1;
        self.latest_flight_sample = Some(DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: "hlog.flight_sample".into(),
            message_name: "hlog.flight_sample".into(),
            timestamp_ms,
            fields,
            meta: None,
        });
        if retain_sample {
            self.thin_sample_buffers();
        }

        // Emit schema channel descriptor once (so plot can discover channels).
        if !self.schema_emitted {
            self.schema_emitted = true;
            // We don't emit a channel for schema itself (it's text), but we
            // mark it so the flag is set for any later logic.
        }

        Ok(ProtocolOutput {
            decoded_messages: vec![],
            new_channels,
            channel_samples: vec![],
            logs: vec![],
            ..ProtocolOutput::new()
        })
    }
}

// ---------------------------------------------------------------------------
// ProtocolAdapter impl
// ---------------------------------------------------------------------------

impl ProtocolAdapter for HlogAdapter {
    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        self.buf.extend_from_slice(bytes);

        if let HlogState::Failed(_) = &self.state {
            return ProtocolOutput::new();
        }

        // Try to parse header.
        if matches!(self.state, HlogState::ReadingHeader) {
            if self.buf.len() >= HEADER_SIZE {
                match Self::try_parse_header(&self.buf[..HEADER_SIZE]) {
                    Ok(()) => {
                        self.state = HlogState::Records;
                        self.buf.drain(..HEADER_SIZE);
                    }
                    Err(e) => {
                        self.state = HlogState::Failed(e.clone());
                        return ProtocolOutput {
                            logs: vec![SessionLogEntry {
                                session_id: String::new(),
                                peer_id: None,
                                peer_addr: None,
                                timestamp_ms: 0,
                                level: LogLevel::Error,
                                message: format!("HLOG header rejected: {}", e),
                            }],
                            ..ProtocolOutput::new()
                        };
                    }
                }
            } else {
                // Need more bytes for header.
                return ProtocolOutput::new();
            }
        }

        // Parse records — limit per call to keep event JSON small.
        let mut output = ProtocolOutput::new();
        let mut offset = 0;
        let mut batch_records: usize = 0;

        loop {
            if batch_records >= MAX_RECORDS_PER_ON_RX {
                break;
            }
            match self.try_parse_record(offset) {
                Some((record_output, new_offset)) => {
                    output
                        .decoded_messages
                        .extend(record_output.decoded_messages);
                    output.new_channels.extend(record_output.new_channels);
                    output.channel_samples.extend(record_output.channel_samples);
                    output.logs.extend(record_output.logs);
                    offset = new_offset;
                    batch_records += 1;

                    if self.completeness == InputCompleteness::Partial {
                        break;
                    }
                }
                None => break, // not enough data
            }
        }

        // Discard consumed bytes, keeping the remainder starting at offset and
        // any unconsumed header bytes we re-append.
        // We always keep from HEADER_SIZE onward (header is re-parsed on each
        // call but that's cheap). Simpler: drain up to `offset`.
        if offset > 0 {
            self.buf.drain(..offset);
        }

        // Cap buffer.
        if self.buf.len() > 65536 {
            self.completeness = InputCompleteness::Partial;
            output.logs.push(SessionLogEntry {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                timestamp_ms: 0,
                level: LogLevel::Warn,
                message: "HLOG parser buffer overflow — discarding excess data".into(),
            });
            self.buf.clear();
        }

        output
    }

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        Err("HLOG parser does not support TX".into())
    }

    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        match &self.state {
            HlogState::Failed(reason) => Err(reason.clone()),
            HlogState::ReadingHeader => {
                if self.buf.is_empty() {
                    Err("Empty HLOG file".into())
                } else {
                    Err("HLOG file too small (less than 32 bytes)".into())
                }
            }
            HlogState::Records => {
                let mut final_output = ProtocolOutput::new();
                if let Some(mut latest) = self.latest_flight_sample.clone() {
                    latest.meta = Some(serde_json::json!({
                        "hlogRecordCount": self.flight_samples_seen,
                        "sampleStride": self.sample_stride,
                        "samplesPerChannel": self.retained_samples_per_channel(),
                    }));
                    final_output.decoded_messages.push(latest);
                }
                final_output.channel_samples = self.build_retained_sample_output();

                // Check for leftover partial record data.
                let remaining = self.buf.len();
                if remaining >= RECORD_HEADER_SIZE {
                    // There's at least a partial record header at the end.
                    // This counts as partial.
                    final_output.logs.push(SessionLogEntry {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: 0,
                        level: LogLevel::Warn,
                        message: format!(
                            "HLOG file truncated: {} bytes of partial record data at end",
                            remaining
                        ),
                    });
                    Ok(InputCloseOutput {
                        output: final_output,
                        completeness: InputCompleteness::Partial,
                    })
                } else if remaining > 0 {
                    // Fewer than 8 trailing bytes — record header not complete.
                    final_output.logs.push(SessionLogEntry {
                        session_id: String::new(),
                        peer_id: None,
                        peer_addr: None,
                        timestamp_ms: 0,
                        level: LogLevel::Warn,
                        message: format!(
                            "HLOG file truncated: {} trailing bytes (incomplete record header)",
                            remaining
                        ),
                    });
                    Ok(InputCloseOutput {
                        output: final_output,
                        completeness: InputCompleteness::Partial,
                    })
                } else {
                    // Clean EOF.
                    Ok(InputCloseOutput {
                        output: final_output,
                        completeness: self.completeness,
                    })
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn read_f32_le(buf: &[u8], pos: usize) -> Result<f32, String> {
    if pos + 4 > buf.len() {
        return Err(format!("Out of bounds reading f32 at {}", pos));
    }
    let bytes: [u8; 4] = [buf[pos], buf[pos + 1], buf[pos + 2], buf[pos + 3]];
    Ok(f32::from_le_bytes(bytes))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_valid_header() -> Vec<u8> {
        let mut hdr = vec![0u8; 32];
        hdr[0..4].copy_from_slice(b"HLOG");
        hdr[4..6].copy_from_slice(&1u16.to_le_bytes()); // version
        hdr[6..8].copy_from_slice(&32u16.to_le_bytes()); // header_size
        hdr[12..16].copy_from_slice(&8u32.to_le_bytes()); // record_header_size
        hdr
    }

    fn make_schema_record(time_ms: u32, text: &str) -> Vec<u8> {
        let mut rec = vec![];
        rec.extend_from_slice(&1u16.to_le_bytes()); // type
        rec.extend_from_slice(&(text.len() as u16).to_le_bytes()); // length
        rec.extend_from_slice(&time_ms.to_le_bytes());
        rec.extend_from_slice(text.as_bytes());
        rec
    }

    fn make_flight_sample_record(time_ms: u32, payload: &[u8]) -> Vec<u8> {
        let mut rec = vec![];
        rec.extend_from_slice(&10u16.to_le_bytes());
        rec.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        rec.extend_from_slice(&time_ms.to_le_bytes());
        rec.extend_from_slice(payload);
        rec
    }

    #[test]
    fn rejects_bad_magic() {
        let mut adapter = HlogAdapter::new();
        let mut buf = vec![0u8; 32];
        buf[0..4].copy_from_slice(b"XXXX");
        let output = adapter.on_rx(&buf, 0);
        assert!(output.logs.iter().any(|l| l.message.contains("magic")));
        assert!(matches!(adapter.state, HlogState::Failed(_)));
    }

    #[test]
    fn rejects_wrong_version() {
        let mut adapter = HlogAdapter::new();
        let mut buf = vec![0u8; 32];
        buf[0..4].copy_from_slice(b"HLOG");
        buf[4..6].copy_from_slice(&2u16.to_le_bytes());
        let output = adapter.on_rx(&buf, 0);
        assert!(output.logs.iter().any(|l| l.message.contains("version")));
    }

    #[test]
    fn parses_schema_record() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();
        data.extend_from_slice(&make_schema_record(0, "test_schema"));

        let output = adapter.on_rx(&data, 0);
        assert!(output
            .decoded_messages
            .iter()
            .any(|m| m.message_key == "hlog.schema"));
    }

    #[test]
    fn parses_flight_sample_record() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();

        // Build a minimal flight_sample payload (312 bytes).
        let mut payload = vec![0u8; 312];
        // Set desired_pos.1 to 1.0
        payload[0..4].copy_from_slice(&1.0f32.to_le_bytes());
        // Set arm (offset 304) to 1
        payload[304] = 1;

        let mut rec = vec![];
        rec.extend_from_slice(&10u16.to_le_bytes()); // type=10
        rec.extend_from_slice(&312u16.to_le_bytes()); // length
        rec.extend_from_slice(&100u32.to_le_bytes()); // time_ms
        rec.extend_from_slice(&payload);

        data.extend_from_slice(&rec);

        let output = adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();
        let samples: Vec<_> = close
            .output
            .decoded_messages
            .iter()
            .filter(|m| m.message_key == "hlog.flight_sample")
            .collect();
        assert_eq!(samples.len(), 1);

        let sample = &samples[0];
        assert_eq!(sample.timestamp_ms, 100);

        // Check desired_pos.1
        let dp1 = sample.fields.iter().find(|f| {
            if let DecodedField::Number { key, .. } = f {
                key == "desired_pos.1"
            } else {
                false
            }
        });
        assert!(dp1.is_some());

        // Check channels emitted.
        assert!(output
            .new_channels
            .iter()
            .any(|s| s.channel_key == "desired_pos.1"));
        assert!(close
            .output
            .channel_samples
            .iter()
            .any(|s| s.channel_key == "desired_pos.1"));
        let desired_pos_channel = output
            .new_channels
            .iter()
            .find(|c| c.channel_key == "desired_pos.1")
            .expect("desired_pos.1 channel descriptor should be emitted");
        assert_eq!(
            desired_pos_channel.source_message_name.as_deref(),
            Some("desired_pos")
        );
        assert_eq!(
            desired_pos_channel.source_field_key.as_deref(),
            Some("desired_pos.1")
        );
    }

    #[test]
    fn on_input_closed_complete() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();
        data.extend_from_slice(&make_schema_record(0, "s"));

        adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Complete);
    }

    #[test]
    fn on_input_closed_partial_trailing_bytes() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();
        data.extend_from_slice(&make_schema_record(0, "s"));
        // Append trailing garbage (fewer than 8 bytes).
        data.extend_from_slice(&[0x00, 0x01, 0x02]);

        adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();
        assert_eq!(close.completeness, InputCompleteness::Partial);
    }

    #[test]
    fn parses_split_header_and_record_incrementally() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();

        let mut payload = vec![0u8; 312];
        payload[0..4].copy_from_slice(&1.0f32.to_le_bytes());

        let mut rec = vec![];
        rec.extend_from_slice(&10u16.to_le_bytes());
        rec.extend_from_slice(&312u16.to_le_bytes());
        rec.extend_from_slice(&250u32.to_le_bytes());
        rec.extend_from_slice(&payload);

        data.extend_from_slice(&rec);

        let output1 = adapter.on_rx(&data[..16], 0);
        assert!(output1.decoded_messages.is_empty());

        let output2 = adapter.on_rx(&data[16..40], 0);
        assert!(output2.decoded_messages.is_empty());

        let output3 = adapter.on_rx(&data[40..], 0);
        let close = adapter.on_input_closed().unwrap();
        let samples: Vec<_> = close
            .output
            .decoded_messages
            .iter()
            .filter(|m| m.message_key == "hlog.flight_sample")
            .collect();
        assert_eq!(samples.len(), 1);
        assert_eq!(samples[0].timestamp_ms, 250);
        assert!(output3
            .new_channels
            .iter()
            .any(|s| s.channel_key == "desired_pos.1"));
        assert!(close
            .output
            .channel_samples
            .iter()
            .any(|s| s.channel_key == "desired_pos.1"));
    }

    #[test]
    fn on_input_closed_empty_file() {
        let mut adapter = HlogAdapter::new();
        let result = adapter.on_input_closed();
        assert!(result.is_err());
    }

    #[test]
    fn on_input_closed_header_too_small() {
        let mut adapter = HlogAdapter::new();
        adapter.on_rx(&[0; 16], 0);
        let result = adapter.on_input_closed();
        assert!(result.is_err());
    }

    #[test]
    fn flight_sample_wrong_length_truncates() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();

        // Flight sample with wrong length.
        let mut rec = vec![];
        rec.extend_from_slice(&10u16.to_le_bytes());
        rec.extend_from_slice(&200u16.to_le_bytes()); // wrong length
        rec.extend_from_slice(&0u32.to_le_bytes());
        rec.extend_from_slice(&[0u8; 200]);

        data.extend_from_slice(&rec);
        adapter.on_rx(&data, 0);
        assert_eq!(adapter.completeness, InputCompleteness::Partial);
    }

    #[test]
    fn unknown_record_type_skipped() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();

        // Unknown type=99 with valid payload.
        let mut rec = vec![];
        rec.extend_from_slice(&99u16.to_le_bytes());
        rec.extend_from_slice(&4u16.to_le_bytes());
        rec.extend_from_slice(&0u32.to_le_bytes());
        rec.extend_from_slice(&[0; 4]);

        data.extend_from_slice(&rec);
        let output = adapter.on_rx(&data, 0);
        // Should parse without error, just no decoded messages.
        assert!(output.decoded_messages.is_empty());
    }

    #[test]
    fn all_channels_emitted() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();

        let payload = vec![0u8; 312];
        let mut rec = vec![];
        rec.extend_from_slice(&10u16.to_le_bytes());
        rec.extend_from_slice(&312u16.to_le_bytes());
        rec.extend_from_slice(&0u32.to_le_bytes());
        rec.extend_from_slice(&payload);

        data.extend_from_slice(&rec);
        let output = adapter.on_rx(&data, 0);
        let close = adapter.on_input_closed().unwrap();

        // All float fields + uint8 fields should produce channels.
        // 16*3 float[3] + 3*4 float[4] + 16 float[16] + 8 uint8
        // = 48 + 12 + 16 + 8 = 84 channels
        assert_eq!(output.new_channels.len(), 84);
        assert_eq!(close.output.channel_samples.len(), 84);
    }

    #[test]
    fn large_hlog_samples_are_decimated() {
        let mut adapter = HlogAdapter::new();
        let mut data = make_valid_header();
        let mut payload = vec![0u8; 312];

        for time_ms in 0..(MAX_HLOG_SAMPLES_PER_CHANNEL as u32 + 3) {
            payload[0..4].copy_from_slice(&(time_ms as f32).to_le_bytes());
            data.extend_from_slice(&make_flight_sample_record(time_ms, &payload));
        }

        let mut new_channel_count = 0;
        for chunk in data.chunks(65536) {
            let output = adapter.on_rx(chunk, 0);
            new_channel_count += output.new_channels.len();
        }

        assert_eq!(new_channel_count, 84);
        assert!(adapter.sample_stride > 1);

        let close = adapter.on_input_closed().unwrap();
        let desired_pos_samples = close
            .output
            .channel_samples
            .iter()
            .filter(|sample| sample.channel_key == "desired_pos.1")
            .collect::<Vec<_>>();

        assert!(desired_pos_samples.len() <= MAX_HLOG_SAMPLES_PER_CHANNEL);
        assert!(desired_pos_samples.len() > MAX_HLOG_SAMPLES_PER_CHANNEL / 2);
        assert_eq!(
            desired_pos_samples
                .first()
                .map(|sample| sample.timestamp_ms),
            Some(0)
        );
    }
}
