//! Whole-value encoding; 64-bit integers cross IPC as decimal strings.
use serde_json::{json, Value};

pub(super) fn width(kind: u8) -> Option<usize> {
    match kind {
        1 | 7 | 8 => Some(1),
        2 | 3 | 6 => Some(4),
        4 | 5 => Some(8),
        _ => None,
    }
}

pub(super) fn decode(kind: u8, count: u16, size: u16, bytes: &[u8]) -> Result<Value, String> {
    let width = width(kind).ok_or("Unknown Hammer parameter type")?;
    if count == 0 || count as usize * width != size as usize || bytes.len() != size as usize {
        return Err("Parameter element count, size and value length disagree".into());
    }
    if kind == 8 {
        let nul = bytes
            .iter()
            .position(|byte| *byte == 0)
            .ok_or("String parameter is not NUL terminated")?;
        if bytes[nul..].iter().any(|byte| *byte != 0) {
            return Err("String padding must be zero".into());
        }
        return String::from_utf8(bytes[..nul].to_vec())
            .map(Value::String)
            .map_err(|_| "Invalid UTF-8 string value".into());
    }
    let mut values = Vec::with_capacity(count as usize);
    for bytes in bytes.chunks_exact(width) {
        values.push(match kind {
            1 => match bytes[0] {
                0 => json!(false),
                1 => json!(true),
                _ => return Err("BOOL must be zero or one".into()),
            },
            2 => json!(i32::from_le_bytes(bytes.try_into().unwrap())),
            3 => json!(u32::from_le_bytes(bytes.try_into().unwrap())),
            4 => json!(i64::from_le_bytes(bytes.try_into().unwrap()).to_string()),
            5 => json!(u64::from_le_bytes(bytes.try_into().unwrap()).to_string()),
            6 => {
                let value = f32::from_le_bytes(bytes.try_into().unwrap());
                if !value.is_finite() {
                    return Err("Non-finite FLOAT32 parameter".into());
                }
                json!(value)
            }
            7 => json!(bytes[0]),
            _ => unreachable!(),
        });
    }
    Ok(if count == 1 && kind != 7 {
        values.remove(0)
    } else {
        Value::Array(values)
    })
}

pub(super) fn encode(kind: u8, count: u16, size: u16, value: &Value) -> Result<Vec<u8>, String> {
    if size == 0 || size > 224 {
        return Err("Whole values must fit in 224 bytes".into());
    }
    encode_metadata(kind, count, size, value)
}

pub(super) fn encode_metadata(
    kind: u8,
    count: u16,
    size: u16,
    value: &Value,
) -> Result<Vec<u8>, String> {
    if size == 0 || size > 256 {
        return Err("Parameter values must fit in 256 bytes".into());
    }
    if width(kind).map(|width| count as usize * width) != Some(size as usize) {
        return Err("Invalid parameter shape".into());
    }
    if kind == 8 {
        let value = value.as_str().ok_or("Expected a string")?;
        if value.as_bytes().contains(&0) || value.len() >= size as usize {
            return Err(format!(
                "UTF-8 string needs a NUL terminator within {size} bytes"
            ));
        }
        let mut bytes = vec![0; size as usize];
        bytes[..value.len()].copy_from_slice(value.as_bytes());
        return Ok(bytes);
    }
    let values = match value {
        Value::Array(values) => values.clone(),
        _ if count == 1 && kind != 7 => vec![value.clone()],
        _ => return Err("Expected a complete array value".into()),
    };
    if values.len() != count as usize {
        return Err(format!("Expected exactly {count} elements"));
    }
    let mut bytes = Vec::with_capacity(size as usize);
    for value in values {
        let encoded = match kind {
            1 => vec![u8::from(value.as_bool().ok_or("Expected true or false")?)],
            2 => i32::try_from(value.as_i64().ok_or("Expected an INT32 integer")?)
                .map_err(|_| "INT32 overflow")?
                .to_le_bytes()
                .to_vec(),
            3 => u32::try_from(value.as_u64().ok_or("Expected a UINT32 integer")?)
                .map_err(|_| "UINT32 overflow")?
                .to_le_bytes()
                .to_vec(),
            4 => value
                .as_str()
                .ok_or("INT64 must be a decimal string")?
                .parse::<i64>()
                .map_err(|_| "INT64 overflow or invalid decimal")?
                .to_le_bytes()
                .to_vec(),
            5 => value
                .as_str()
                .ok_or("UINT64 must be a decimal string")?
                .parse::<u64>()
                .map_err(|_| "UINT64 overflow or invalid decimal")?
                .to_le_bytes()
                .to_vec(),
            6 => {
                // JavaScript JSON/IPC serializes numeric -0 as +0. Profiles retain its sign.
                let number = if value.as_str() == Some("-0") {
                    -0.0_f32
                } else {
                    value.as_f64().ok_or("Expected FLOAT32")? as f32
                };
                if !number.is_finite() {
                    return Err("FLOAT32 overflow".into());
                }
                number.to_le_bytes().to_vec()
            }
            7 => vec![u8::try_from(value.as_u64().ok_or("Expected a byte")?)
                .map_err(|_| "Byte overflow")?],
            _ => return Err("Unknown parameter type".into()),
        };
        bytes.extend_from_slice(&encoded);
    }
    Ok(bytes)
}
