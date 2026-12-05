//! Conservative estimates of retained parser allocations (not process RSS).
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
