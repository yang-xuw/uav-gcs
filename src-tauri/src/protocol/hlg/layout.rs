//! HLG topic layouts: each topic's scalars, offsets and keys, resolved once from the
//! schema. Loading, history queries and end-of-file summaries share them.
use super::*;

/// A scalar of a topic payload.
pub(super) struct TopicLeaf {
    offset: usize,
    scalar: Scalar,
    /// `hlg.<topic>.<field path>`, also the decoded field key.
    pub(super) channel_key: String,
    /// The field path without the message key.
    pub(super) local_key: String,
    pub(super) unit: Option<String>,
}

pub(super) struct TopicLayout {
    id: u16,
    topic: String,
    /// `hlg.<topic>`
    pub(super) message_key: String,
    payload_size: usize,
    pub(super) leaves: Vec<TopicLeaf>,
    /// The topic's own `timestamp` field, when it is a single uint64.
    time_offset: Option<usize>,
}

impl TopicLayout {
    /// `types` have been validated: they exist, are not recursive and fit a payload.
    pub(super) fn new(
        id: u16,
        topic: &str,
        type_name: &str,
        types: &HashMap<String, TypeDef>,
    ) -> Result<Self, String> {
        let mut layout = Self {
            id,
            topic: topic.to_owned(),
            message_key: format!("hlg.{topic}"),
            payload_size: 0,
            leaves: Vec::new(),
            time_offset: None,
        };
        let prefix = layout.message_key.clone();
        layout.collect(type_name, types, &prefix, true)?;
        Ok(layout)
    }

    fn collect(
        &mut self,
        type_name: &str,
        types: &HashMap<String, TypeDef>,
        prefix: &str,
        root: bool,
    ) -> Result<(), String> {
        let definition = types
            .get(type_name)
            .ok_or_else(|| format!("Unknown HLG type {type_name}"))?;
        for field in &definition.fields {
            let unit = field
                .comment
                .strip_prefix('[')
                .and_then(|text| text.split_once(']'))
                .map(|(unit, _)| unit.to_owned());
            for index in 0..field.array_length.unwrap_or(1) {
                let key = if field.array_length.is_some() {
                    format!("{prefix}.{}.{}", field.name, index + 1)
                } else {
                    format!("{prefix}.{}", field.name)
                };
                let Some(scalar) = Scalar::from_name(&field.type_name) else {
                    self.collect(&field.type_name, types, &key, false)?;
                    continue;
                };
                if root
                    && field.array_length.is_none()
                    && field.name == "timestamp"
                    && matches!(scalar, Scalar::U64)
                {
                    self.time_offset = Some(self.payload_size);
                }
                self.leaves.push(TopicLeaf {
                    offset: self.payload_size,
                    scalar,
                    local_key: key[self.message_key.len() + 1..].to_owned(),
                    channel_key: key,
                    unit: unit.clone(),
                });
                self.payload_size += scalar.width();
            }
        }
        Ok(())
    }

    /// Reads a record's scalars into `values`, Booleans as 0 or 1, and returns its
    /// source time in microseconds.
    pub(super) fn decode(
        &self,
        payload: &[u8],
        start_boot_us: u64,
        values: &mut Vec<f64>,
    ) -> Result<u64, String> {
        if payload.len() != self.payload_size {
            return Err(format!(
                "HLG topic {} has the wrong payload length",
                self.topic
            ));
        }
        values.clear();
        for leaf in &self.leaves {
            let bytes = &payload[leaf.offset..leaf.offset + leaf.scalar.width()];
            if matches!(leaf.scalar, Scalar::Bool) && bytes[0] > 1 {
                return Err(format!("Invalid HLG boolean field {}", leaf.channel_key));
            }
            values.push(scalar_value(leaf.scalar, bytes));
        }
        Ok(self
            .time_offset
            .map_or(start_boot_us, |offset| le_u64(&payload[offset..offset + 8])))
    }

    /// The message of a record decoded with `decode`. Values that are not finite
    /// stay inspectable as text.
    pub(super) fn message(&self, timestamp_us: u64, values: &[f64]) -> DecodedMessage {
        let fields = self
            .leaves
            .iter()
            .zip(values)
            .map(|(leaf, &value)| {
                let key = leaf.channel_key.clone();
                if matches!(leaf.scalar, Scalar::Bool) {
                    DecodedField::Boolean {
                        key,
                        value: value == 1.0,
                    }
                } else if value.is_finite() {
                    DecodedField::Number {
                        key,
                        value,
                        unit: leaf.unit.clone(),
                    }
                } else {
                    DecodedField::String {
                        key,
                        value: value.to_string(),
                    }
                }
            })
            .collect();
        DecodedMessage {
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            message_key: self.message_key.clone(),
            message_name: self.message_key.clone(),
            timestamp_ms: timestamp_us / 1000,
            fields,
            meta: Some(
                serde_json::json!({ "recordId": self.id, "timestampUs": timestamp_us.to_string() }),
            ),
        }
    }

    pub(super) fn memory_bytes(&self) -> usize {
        256 + self.topic.capacity()
            + self.message_key.capacity()
            + self
                .leaves
                .iter()
                .map(|leaf| {
                    128 + leaf.channel_key.capacity()
                        + leaf.local_key.capacity()
                        + leaf.unit.as_ref().map_or(0, String::capacity)
                })
                .sum::<usize>()
    }
}
