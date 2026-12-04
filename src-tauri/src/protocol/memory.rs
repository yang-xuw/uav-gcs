//! Conservative estimates of retained parser allocations (not process RSS).
use crate::session::types::{DecodedField, DecodedMessage};

pub(super) fn message_bytes(message: &DecodedMessage) -> usize {
    256 + message.message_key.capacity()
        + message.message_name.capacity()
        + message
            .fields
            .iter()
            .map(|field| {
                128 + match field {
                    DecodedField::Number { key, unit, .. } => {
                        key.capacity() + unit.as_ref().map_or(0, String::capacity)
                    }
                    DecodedField::String { key, value } => key.capacity() + value.capacity(),
                    DecodedField::Boolean { key, .. } => key.capacity(),
                    DecodedField::Array { key, value } => {
                        key.capacity() + value.iter().map(json_bytes).sum::<usize>()
                    }
                }
            })
            .sum::<usize>()
}

pub(super) fn json_bytes(value: &serde_json::Value) -> usize {
    64 + match value {
        serde_json::Value::String(value) => value.capacity(),
        serde_json::Value::Array(values) => values.iter().map(json_bytes).sum(),
        serde_json::Value::Object(values) => values
            .iter()
            .map(|(key, value)| key.capacity() + json_bytes(value))
            .sum(),
        _ => 0,
    }
}
