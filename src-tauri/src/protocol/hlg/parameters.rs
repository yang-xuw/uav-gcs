//! HLG snapshots keep typed values independently of telemetry message history.
use super::*;
use crate::session::types::LogParameterValue;
use serde_json::{json, Value};

pub(super) struct Snapshot {
    pub file_offset: u64,
    pub expected: usize,
    pub timestamp_us: u64,
    pub parameters: Vec<LogParameterValue>,
    pub ids: HashSet<u16>,
    pub names: HashSet<String>,
}

pub(super) fn decode_parameter(payload: &[u8]) -> Result<LogParameterValue, String> {
    if payload.len() < 5 {
        return Err("HLG parameter record is too short".into());
    }
    let id = le_u16(&payload[..2]);
    if id == 0 || id == u16::MAX {
        return Err("Invalid HLG parameter ID".into());
    }
    let name_end = 5 + le_u16(&payload[3..5]) as usize;
    let name = std::str::from_utf8(
        payload
            .get(5..name_end)
            .ok_or("HLG parameter name is truncated")?,
    )
    .map_err(|_| "HLG parameter name is not UTF-8")?;
    if name.is_empty() {
        return Err("HLG parameter name is empty".into());
    }
    let bytes = &payload[name_end..];
    let kind = payload[2];
    let width = match kind {
        1 | 7 | 8 => 1,
        2 | 3 | 6 => 4,
        4 | 5 => 8,
        _ => return Err(format!("Unknown HLG parameter value type {kind}")),
    };
    if bytes.is_empty() || bytes.len() % width != 0 {
        return Err(format!("Invalid HLG parameter value size for {name}"));
    }
    let mut read_error = None;
    let value = if kind == 8 {
        let end = bytes
            .iter()
            .position(|byte| *byte == 0)
            .ok_or("HLG string parameter is not NUL terminated")?;
        json!(std::str::from_utf8(&bytes[..end]).map_err(|_| "HLG string parameter is not UTF-8")?)
    } else {
        let mut values = Vec::with_capacity(bytes.len() / width);
        for item in bytes.chunks_exact(width) {
            values.push(match kind {
                1 => match item[0] {
                    0 => json!(false),
                    1 => json!(true),
                    _ => return Err("Invalid HLG boolean parameter".into()),
                },
                2 => json!(i32::from_le_bytes(item.try_into().unwrap())),
                3 => json!(u32::from_le_bytes(item.try_into().unwrap())),
                4 => json!(i64::from_le_bytes(item.try_into().unwrap()).to_string()),
                5 => json!(u64::from_le_bytes(item.try_into().unwrap()).to_string()),
                6 => {
                    let value = f32::from_le_bytes(item.try_into().unwrap());
                    if !value.is_finite() {
                        read_error = Some("Non-finite FLOAT32 value in log snapshot".into());
                        json!(value.to_string())
                    } else if value == 0.0 && value.is_sign_negative() {
                        json!("-0")
                    } else {
                        json!(value)
                    }
                }
                7 => json!(item[0]),
                _ => unreachable!(),
            });
        }
        if values.len() == 1 && kind != 7 {
            values.remove(0)
        } else {
            Value::Array(values)
        }
    };
    Ok(LogParameterValue {
        name: name.into(),
        parameter_id: id,
        protocol: "hammer",
        param_type: format!("HAMMER_PARAM_TYPE_{kind}"),
        value_size: bytes.len(),
        element_count: bytes.len() / width,
        value,
        read_error,
    })
}
