//! Flattened numeric layouts of ULog subscriptions.
//!
//! Walking a nested format and building every key string for each record costs
//! several allocations per value. A layout resolves a subscription's numeric fields,
//! keys and flight overview channels once; each record then only reads its values.
//! Records that do not fit a layout use the exact decoder in `messages.rs`, which
//! reports why.
use super::flight::FlightDerivations;
use super::schema::{
    is_timestamp_field, join_key, read_primitive, UlgFormatDef, UlgPrimitive, UlgValueDecoder,
};
use super::{message_key, UlgSubscription};
use std::collections::{HashMap, HashSet};

/// A ULog message is at most this long, so no record fits a larger layout.
const MAX_PAYLOAD: usize = u16::MAX as usize;

/// A numeric scalar of the payload.
#[derive(Debug)]
struct UlgLeaf {
    offset: usize,
    primitive: UlgPrimitive,
    /// Timestamp fields hold microseconds and are published in seconds.
    seconds: bool,
}

/// A published channel: the layout's leaves in payload order, then its flight
/// overview channels.
#[derive(Debug)]
pub(super) struct UlgChannel {
    pub(super) local_key: String,
    pub(super) channel_key: String,
    pub(super) unit: Option<&'static str>,
}

#[derive(Debug)]
pub(super) struct UlgLayout {
    pub(super) message_key: String,
    leaves: Vec<UlgLeaf>,
    pub(super) channels: Vec<UlgChannel>,
    pub(super) derivations: FlightDerivations,
    /// The first unsigned `timestamp` leaf, the record's source time.
    time_leaf: Option<usize>,
    /// Shorter payloads take the exact decoder.
    required_len: usize,
}

impl UlgLayout {
    /// `None` when the format cannot be resolved.
    pub(super) fn new(
        formats: &HashMap<String, UlgFormatDef>,
        subscription: &UlgSubscription,
    ) -> Option<Self> {
        let format = formats.get(&subscription.message_name)?;
        let mut builder = Builder {
            decoder: UlgValueDecoder { formats },
            visiting: HashSet::new(),
            leaves: Vec::new(),
            local_keys: Vec::new(),
            field_names: Vec::new(),
            required_len: 0,
        };
        let end = builder.collect(format, 0, "", true).ok()?;
        let required_len = builder.required_len.max(end);
        let message_key = message_key(&subscription.message_name, subscription.multi_id);
        let time_leaf = builder
            .leaves
            .iter()
            .zip(&builder.field_names)
            .position(|(leaf, name)| *name == "timestamp" && leaf.primitive.is_unsigned());
        let keys = builder
            .local_keys
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>();
        let derivations = FlightDerivations::new(&subscription.message_name, &keys);
        let mut channels = builder
            .leaves
            .iter()
            .zip(builder.local_keys)
            .map(|(leaf, local_key)| UlgChannel {
                channel_key: format!("{message_key}.{local_key}"),
                local_key,
                unit: leaf.seconds.then_some("s"),
            })
            .collect::<Vec<_>>();
        channels.extend(derivations.channels().iter().map(|channel| UlgChannel {
            local_key: channel.local_key.to_string(),
            channel_key: format!("{message_key}.{}", channel.local_key),
            unit: Some(channel.unit),
        }));
        Some(Self {
            message_key,
            leaves: builder.leaves,
            channels,
            derivations,
            time_leaf,
            required_len,
        })
    }

    pub(super) fn leaf_count(&self) -> usize {
        self.leaves.len()
    }

    /// Reads the leaf values into `values` and returns the record's source time, or
    /// `None` when the payload is too short for this layout.
    pub(super) fn decode(&self, data: &[u8], values: &mut Vec<f64>) -> Option<Option<u64>> {
        if data.len() < self.required_len {
            return None;
        }
        values.clear();
        let mut time_us = None;
        for (index, leaf) in self.leaves.iter().enumerate() {
            let read = read_primitive(data, leaf.offset, leaf.primitive).ok()?;
            if Some(index) == self.time_leaf {
                time_us = read.unsigned;
            }
            values.push(if leaf.seconds {
                read.value / 1_000_000.0
            } else {
                read.value
            });
        }
        Some(time_us)
    }

    pub(super) fn memory_bytes(&self) -> usize {
        256 + self.message_key.capacity()
            + self.leaves.capacity() * std::mem::size_of::<UlgLeaf>()
            + self
                .channels
                .iter()
                .map(|channel| 128 + channel.local_key.capacity() + channel.channel_key.capacity())
                .sum::<usize>()
    }
}

/// Walks a format like `UlgValueDecoder::parse_format_values`, recording offsets
/// instead of reading values.
struct Builder<'a> {
    decoder: UlgValueDecoder<'a>,
    visiting: HashSet<String>,
    leaves: Vec<UlgLeaf>,
    local_keys: Vec<String>,
    /// Each leaf's own field name, without nesting or array prefixes.
    field_names: Vec<&'a str>,
    /// The end of the last primitive field. The exact decoder bounds-checks every
    /// primitive, including characters, but not padding.
    required_len: usize,
}

impl<'a> Builder<'a> {
    fn collect(
        &mut self,
        format: &'a UlgFormatDef,
        mut offset: usize,
        prefix: &str,
        top_level: bool,
    ) -> Result<usize, String> {
        for (field_index, field) in format.fields.iter().enumerate() {
            let field_prefix = join_key(prefix, &field.name);
            let field_size = self.decoder.field_size(field, &mut self.visiting)?;

            if field.name.starts_with("_padding") {
                let trailing = top_level && field_index + 1 == format.fields.len();
                if trailing {
                    // The exact decoder accepts records that omit trailing padding.
                    self.required_len = self.required_len.max(offset);
                    return Ok(offset);
                }
                offset = offset.saturating_add(field_size);
                continue;
            }

            if field.array_len > MAX_PAYLOAD || offset.saturating_add(field_size) > MAX_PAYLOAD {
                return Err(format!("ULG field {field_prefix} exceeds the message size"));
            }
            if let Some(primitive) = UlgPrimitive::from_type_name(&field.type_name) {
                for index in 0..field.array_len {
                    if !matches!(primitive, UlgPrimitive::Char) {
                        self.leaves.push(UlgLeaf {
                            offset,
                            primitive,
                            seconds: is_timestamp_field(&field.name),
                        });
                        self.local_keys.push(if field.array_len > 1 {
                            format!("{}.{}", field_prefix, index + 1)
                        } else {
                            field_prefix.clone()
                        });
                        self.field_names.push(&field.name);
                    }
                    offset += primitive.size();
                }
                self.required_len = self.required_len.max(offset);
            } else {
                let nested_format = self
                    .decoder
                    .formats
                    .get(&field.type_name)
                    .ok_or_else(|| format!("Unknown nested ULG type {}", field.type_name))?;
                for index in 0..field.array_len {
                    let nested_prefix = if field.array_len > 1 {
                        format!("{}.{}", field_prefix, index + 1)
                    } else {
                        field_prefix.clone()
                    };
                    if !self.visiting.insert(field.type_name.clone()) {
                        return Err(format!("Recursive ULG type {}", field.type_name));
                    }
                    offset = self.collect(nested_format, offset, &nested_prefix, false)?;
                    self.visiting.remove(&field.type_name);
                }
            }
        }
        Ok(offset)
    }
}
