use std::time::{SystemTime, UNIX_EPOCH};

use mavlink::dialects::ardupilotmega::MavMessage;
use mavlink::Message;
use mavlink::{MavFrame, MavHeader, MavlinkVersion, MAVLinkV2MessageRaw};

use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};
use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedField, DecodedMessage, ParserCapabilities,
    SessionLogEntry,
};

// ---------------------------------------------------------------------------
// MAVLink protocol adapter
// ---------------------------------------------------------------------------

pub struct MavlinkAdapter {
    /// Accumulated raw bytes not yet processed into complete frames.
    rx_buf: Vec<u8>,
    /// Set of channel keys already emitted as descriptors.
    known_channels: std::collections::HashSet<String>,
}

impl MavlinkAdapter {
    pub fn new() -> Self {
        Self {
            rx_buf: Vec::with_capacity(4096),
            known_channels: std::collections::HashSet::new(),
        }
    }
}

impl ProtocolAdapter for MavlinkAdapter {
    fn id(&self) -> &'static str {
        "mavlink"
    }

    fn display_name(&self) -> &'static str {
        "MAVLink"
    }

    fn capabilities(&self) -> ParserCapabilities {
        ParserCapabilities {
            decoded_view: true,
            numeric_channels: true,
            protocol_panel: Some("mavlink-flight".into()),
            tx_templates: true,
        }
    }

    fn on_rx(&mut self, bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();

        self.rx_buf.extend_from_slice(bytes);

        loop {
            let (frame_opt, consumed) = extract_frame(&self.rx_buf);

            if consumed == 0 {
                break;
            }

            if let Some(frame) = frame_opt {
                let ts = now_millis();
                let header = frame.header();
                let msg_name = frame.msg.message_name().to_string();
                let msg_key = format!("{}/{}/{}", msg_name, header.system_id, header.component_id);

                // --- Decoded message ---
                let fields = extract_decoded_fields(&frame.msg);

                output.decoded_messages.push(DecodedMessage {
                    session_id: String::new(),
                    message_key: msg_key,
                    message_name: msg_name.clone(),
                    timestamp_ms: ts,
                    fields,
                    meta: Some(serde_json::json!({
                        "messageId": frame.msg.message_id(),
                        "systemId": header.system_id,
                        "componentId": header.component_id,
                        "packetSequence": header.sequence,
                    })),
                });

                // --- Numeric channels ---
                let channel_prefix = format!("mavlink.{}", msg_name.to_uppercase());
                if let Some(last_msg) = output.decoded_messages.last() {
                    for field in &last_msg.fields {
                        if let DecodedField::Number { key, value, unit } = field {
                            let channel_key = format!("{}.{}", channel_prefix, key);

                            output.channel_samples.push(ChannelSample {
                                session_id: String::new(),
                                timestamp_ms: ts,
                                channel_key: channel_key.clone(),
                                value: *value,
                            });

                            if self.known_channels.insert(channel_key.clone()) {
                                output.new_channels.push(ChannelDescriptor {
                                    session_id: String::new(),
                                    channel_key,
                                    display_name: format!("{}.{}", msg_name, key),
                                    unit: unit.clone(),
                                    source_message_name: Some(msg_name.clone()),
                                    source_field_key: Some(key.clone()),
                                    tags: None,
                                });
                            }
                        }
                    }
                }
            }

            self.rx_buf.drain(..consumed);
        }

        // Cap buffer to prevent unbounded growth on bad data.
        if self.rx_buf.len() > 8192 {
            output.logs.push(SessionLogEntry {
                session_id: String::new(),
                timestamp_ms: now_millis(),
                level: crate::session::types::LogLevel::Warn,
                message: format!(
                    "MAVLink parser: discarding {} bytes of unparseable data",
                    self.rx_buf.len()
                ),
            });
            self.rx_buf.clear();
        }

        output
    }

    fn build_tx(&mut self, request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        match request.command_id.as_str() {
            "mavlink.arm" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
                1.0,
            )
            .map(|bytes| vec![bytes]),
            "mavlink.disarm" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
                0.0,
            )
            .map(|bytes| vec![bytes]),
            "mavlink.rtl" => build_command_long(
                mavlink::dialects::ardupilotmega::MavCmd::MAV_CMD_NAV_RETURN_TO_LAUNCH,
                0.0,
            )
            .map(|bytes| vec![bytes]),
            _ => Err(format!("Unknown MAVLink command: {}", request.command_id)),
        }
    }
}

// ---------------------------------------------------------------------------
// Frame extraction
// ---------------------------------------------------------------------------

/// Try to extract one MAVLink frame from the beginning of `buf`.
/// Returns `(Option<MavFrame>, bytes_consumed)`.
/// `bytes_consumed` is always > 0 when progress was made.
///
/// Wire format:
///   V1: magic(1) + len(1) + seq(1) + sys(1) + comp(1) + msg(1) + payload + ck(2)
///   V2: magic(1) + len(2) + incompat(1) + compat(1) + seq(1) + sys(1) + comp(1) + msg(3) + payload + ck(2) + sig(13 opt)
///
/// MavFrame::deser expects input starting at `seq`, continuing through the payload.
fn extract_frame(buf: &[u8]) -> (Option<MavFrame<MavMessage>>, usize) {
    if buf.is_empty() {
        return (None, 0);
    }

    // Find the first STX byte.
    let stx_pos = match buf.iter().position(|&b| b == 0xFE || b == 0xFD) {
        Some(pos) => pos,
        None => return (None, buf.len()), // no STX found, discard all noise
    };

    // Work on the slice starting at STX.
    let buf = &buf[stx_pos..];
    debug_assert!(!buf.is_empty());

    match buf[0] {
        0xFE => {
            // --- V1 ---
            // Need at least magic + len.
            if buf.len() < 2 {
                return (None, stx_pos);
            }
            let payload_len = buf[1] as usize;
            let frame_len = 8 + payload_len; // magic(1) + len(1) + seq+sys+comp+msg(4) + payload + ck(2)

            if buf.len() < frame_len {
                return (None, stx_pos);
            }

            // MavFrame::deser(V1) expects: seq(1) + sys(1) + comp(1) + msg(1) + payload = 4 + payload_len
            let deser_input = &buf[2..2 + 4 + payload_len];
            match MavFrame::deser(MavlinkVersion::V1, deser_input) {
                Ok(frame) => (Some(frame), stx_pos + frame_len),
                Err(_) => (None, stx_pos + 1),
            }
        }
        0xFD => {
            // --- V2 ---
            // Need at least magic + len(2).
            if buf.len() < 3 {
                return (None, stx_pos);
            }
            let payload_len = u16::from_le_bytes([buf[1], buf[2]]) as usize;
            if payload_len > 255 {
                return (None, stx_pos + 1);
            }
            // Frame without signature: magic(1) + len(2) + incompat(1) + compat(1) + seq+sys+comp+msg(6) + payload + ck(2)
            // = 1 + 2 + 1 + 1 + 6 + payload + 2 = 13 + payload
            let frame_len = 13 + payload_len;
            if buf.len() < frame_len {
                return (None, stx_pos);
            }

            // MavFrame::deser(V2) expects: seq(1) + sys(1) + comp(1) + msg(3) + payload = 6 + payload_len
            // starting at offset 5 from magic.
            let deser_input = &buf[5..5 + 6 + payload_len];
            match MavFrame::deser(MavlinkVersion::V2, deser_input) {
                Ok(frame) => {
                    // If signing is used the next 13 bytes are the signature link; we
                    // consume only the base frame. Any trailing signature bytes will be
                    // skipped by the STX scanner on the next iteration.
                    (Some(frame), stx_pos + frame_len)
                }
                Err(_) => (None, stx_pos + 1),
            }
        }
        _ => unreachable!(),
    }
}

// ---------------------------------------------------------------------------
// Field extraction
// ---------------------------------------------------------------------------

fn extract_decoded_fields(msg: &MavMessage) -> Vec<DecodedField> {
    let value = match serde_json::to_value(msg) {
        Ok(v) => v,
        Err(_) => return vec![],
    };
    let obj = match value.as_object() {
        Some(o) => o,
        None => return vec![],
    };

    let mut fields = Vec::new();
    for (key, val) in obj {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    fields.push(DecodedField::Number {
                        key: key.clone(),
                        value: f,
                        unit: None,
                    });
                } else if let Some(i) = n.as_i64() {
                    fields.push(DecodedField::Number {
                        key: key.clone(),
                        value: i as f64,
                        unit: None,
                    });
                }
            }
            serde_json::Value::String(s) => {
                fields.push(DecodedField::String {
                    key: key.clone(),
                    value: s.clone(),
                });
            }
            serde_json::Value::Bool(b) => {
                fields.push(DecodedField::Boolean {
                    key: key.clone(),
                    value: *b,
                });
            }
            serde_json::Value::Array(arr) => {
                let values: Vec<serde_json::Value> = arr.iter().cloned().collect();
                if !values.is_empty() {
                    let all_numbers = values.iter().all(|v| v.is_number());
                    if all_numbers {
                        for (i, v) in values.iter().enumerate() {
                            if let Some(f) = v.as_f64() {
                                fields.push(DecodedField::Number {
                                    key: format!("{}_{}", key, i),
                                    value: f,
                                    unit: None,
                                });
                            }
                        }
                    } else {
                        fields.push(DecodedField::Array {
                            key: key.clone(),
                            value: values,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    fields
}

// ---------------------------------------------------------------------------
// Command building
// ---------------------------------------------------------------------------

fn build_command_long(
    command: mavlink::dialects::ardupilotmega::MavCmd,
    param1: f32,
) -> Result<Vec<u8>, String> {
    use mavlink::dialects::ardupilotmega::{self as dialect, MavMessage};

    let msg = MavMessage::COMMAND_LONG(dialect::COMMAND_LONG_DATA {
        target_system: 1,
        target_component: 1,
        command,
        confirmation: 0,
        param1,
        param2: 0.0,
        param3: 0.0,
        param4: 0.0,
        param5: 0.0,
        param6: 0.0,
        param7: 0.0,
    });

    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(MavHeader::default(), &msg);
    let payload_len = raw.payload_length() as usize;
    // V2 total frame: magic(1) + header(9) + payload + checksum(2) = 12 + payload
    let len = 12 + payload_len;
    let bytes = raw.as_slice()[..len].to_vec();
    Ok(bytes)
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
