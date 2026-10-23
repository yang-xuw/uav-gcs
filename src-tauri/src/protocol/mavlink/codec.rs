//! Frame decoding and wire-level command construction.
use super::*;

pub(super) fn extract_frame(buf: &[u8]) -> (Option<MavFrame<MavMessage>>, usize) {
    extract_dialect_frame::<MavMessage>(buf)
}

pub(super) enum Packet {
    Standard(MavFrame<MavMessage>),
    Hammer(MavFrame<super::hammer::dialect::MavMessage>),
}

pub(super) fn extract_packet(buf: &[u8]) -> (Option<Packet>, usize) {
    let start = buf
        .iter()
        .position(|byte| matches!(byte, 0xfe | 0xfd))
        .unwrap_or(buf.len());
    let bytes = &buf[start..];
    if bytes.len() >= 10 && bytes[0] == 0xfd {
        let id = u32::from_le_bytes([bytes[7], bytes[8], bytes[9], 0]);
        if super::hammer::dialect::MavMessage::default_message_from_id(id).is_some() {
            let (frame, consumed) =
                extract_dialect_frame::<super::hammer::dialect::MavMessage>(bytes);
            return (frame.map(Packet::Hammer), start + consumed);
        }
    }
    let (frame, consumed) = extract_frame(buf);
    (frame.map(Packet::Standard), consumed)
}

fn extract_dialect_frame<M: Message>(buf: &[u8]) -> (Option<MavFrame<M>>, usize) {
    if buf.is_empty() {
        return (None, 0);
    }

    let stx_pos = match buf.iter().position(|&b| b == 0xFE || b == 0xFD) {
        Some(pos) => pos,
        None => return (None, buf.len()),
    };

    let buf = &buf[stx_pos..];
    debug_assert!(!buf.is_empty());

    match buf[0] {
        0xFE => {
            if buf.len() < 2 {
                return (None, stx_pos);
            }
            let payload_len = buf[1] as usize;
            let frame_len = 8 + payload_len;
            if buf.len() < frame_len {
                return (None, stx_pos);
            }
            let checksum_offset = 6 + payload_len;
            if !valid_checksum::<M>(buf, checksum_offset, u32::from(buf[5])) {
                return (None, stx_pos + 1);
            }
            let deser_input = &buf[2..2 + 4 + payload_len];
            match MavFrame::deser(MavlinkVersion::V1, deser_input) {
                Ok(frame) => (Some(frame), stx_pos + frame_len),
                Err(_) => (None, stx_pos + 1),
            }
        }
        0xFD => {
            if buf.len() < 4 {
                return (None, stx_pos);
            }
            let payload_len = buf[1] as usize;
            let incompat_flags = buf[2];
            if incompat_flags & !0x01 != 0 {
                return (None, stx_pos + 1);
            }
            let has_signature = (incompat_flags & 0x01) != 0;
            let frame_len = 12 + payload_len + if has_signature { 13 } else { 0 };
            if buf.len() < frame_len {
                return (None, stx_pos);
            }
            let message_id = u32::from_le_bytes([buf[7], buf[8], buf[9], 0]);
            if !valid_checksum::<M>(buf, 10 + payload_len, message_id) {
                return (None, stx_pos + 1);
            }
            let deser_input = &buf[4..4 + 6 + payload_len];
            match MavFrame::deser(MavlinkVersion::V2, deser_input) {
                Ok(frame) => (Some(frame), stx_pos + frame_len),
                Err(_) => (None, stx_pos + 1),
            }
        }
        _ => unreachable!(),
    }
}

fn valid_checksum<M: Message>(frame: &[u8], offset: usize, message_id: u32) -> bool {
    let received = u16::from_le_bytes([frame[offset], frame[offset + 1]]);
    received == mavlink::calculate_crc(&frame[1..offset], M::extra_crc(message_id))
}

pub(super) fn extract_decoded_fields(msg: &MavMessage) -> Vec<DecodedField> {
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
        // rust-mavlink serializes enum fields as {"type": "MAV_..."}.
        // Preserve their names in the same string fields consumed by the UI.
        let val = match val {
            serde_json::Value::Object(tagged) if tagged.len() == 1 => tagged
                .get("type")
                .filter(|value| value.is_string())
                .unwrap_or(val),
            _ => val,
        };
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
                let values: Vec<serde_json::Value> = arr.to_vec();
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

pub(super) fn build_command_long(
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
    let len = 12 + payload_len;
    let bytes = raw.as_slice()[..len].to_vec();
    Ok(bytes)
}

pub(super) fn build_autopilot_version_request(target_system: u8, target_component: u8) -> Vec<u8> {
    use mavlink::dialects::ardupilotmega::{self as dialect, MavCmd, MavMessage};

    let msg = MavMessage::COMMAND_LONG(dialect::COMMAND_LONG_DATA {
        target_system,
        target_component,
        command: MavCmd::MAV_CMD_REQUEST_MESSAGE,
        confirmation: 0,
        param1: AUTOPILOT_VERSION_MESSAGE_ID,
        param2: 0.0,
        param3: 0.0,
        param4: 0.0,
        param5: 0.0,
        param6: 0.0,
        param7: 0.0,
    });
    serialize_message(&msg)
}

pub(super) fn build_ftp_remove_file(
    target_system: u8,
    target_component: u8,
    sequence: u16,
    log_id: u32,
) -> Result<Vec<u8>, String> {
    let path = format!("LOGS/LOG{:05}.hlog", log_id);
    let path_bytes = path.as_bytes();
    if path_bytes.len() > 251 - FTP_HEADER_LEN {
        return Err("FTP RemoveFile path is too long".into());
    }

    let mut payload = [0_u8; 251];
    payload[0..2].copy_from_slice(&sequence.to_le_bytes());
    payload[2] = 0; // session
    payload[3] = FTP_OPCODE_REMOVE_FILE;
    payload[4] = path_bytes.len() as u8;
    payload[5] = 0; // req_opcode
    payload[6] = 0; // burst_complete
    payload[7] = 0; // padding
    payload[8..12].copy_from_slice(&0_u32.to_le_bytes());
    payload[FTP_HEADER_LEN..FTP_HEADER_LEN + path_bytes.len()].copy_from_slice(path_bytes);

    let msg = MavMessage::FILE_TRANSFER_PROTOCOL(
        mavlink::dialects::ardupilotmega::FILE_TRANSFER_PROTOCOL_DATA {
            target_network: 0,
            target_system,
            target_component,
            payload,
        },
    );
    Ok(serialize_message(&msg))
}

pub(super) fn serialize_message<M: Message>(msg: &M) -> Vec<u8> {
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(MavHeader::default(), msg);
    let payload_len = raw.payload_length() as usize;
    let len = 12 + payload_len;
    raw.as_slice()[..len].to_vec()
}
