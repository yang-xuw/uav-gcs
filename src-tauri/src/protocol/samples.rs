//! Numeric parser output, grouped by channel.
//!
//! Large logs produce tens of millions of samples. A struct per sample with its own
//! channel key string costs several allocations and a hash lookup each, so parsers
//! append timestamp/value pairs to one series per channel instead.
use std::collections::HashMap;

/// One channel's samples in emission order.
#[derive(Debug, Clone, PartialEq)]
pub struct ChannelSeries {
    pub channel_key: String,
    /// Interleaved `timestamp_ms`/`value` pairs. Fractional milliseconds preserve
    /// microsecond source timestamps.
    pub numbers: Vec<f64>,
}

/// Samples from one parser batch, grouped by channel in first-appearance order.
/// Each channel keeps its push order, including repeated timestamps. Non-finite
/// timestamps or values are not plottable samples and are dropped.
#[derive(Debug, Default)]
pub struct ChannelSamples {
    series: Vec<ChannelSeries>,
    slots: HashMap<String, usize>,
    len: usize,
}

impl ChannelSamples {
    /// The series index of a channel, created on first use. Parsers that write the
    /// same channels for every record can resolve them once per batch.
    pub fn slot(&mut self, channel_key: &str) -> usize {
        if let Some(&slot) = self.slots.get(channel_key) {
            return slot;
        }
        self.series.push(ChannelSeries {
            channel_key: channel_key.to_owned(),
            numbers: Vec::new(),
        });
        self.slots
            .insert(channel_key.to_owned(), self.series.len() - 1);
        self.series.len() - 1
    }

    pub fn push_to(&mut self, slot: usize, timestamp_ms: f64, value: f64) {
        if timestamp_ms.is_finite() && value.is_finite() {
            self.series[slot]
                .numbers
                .extend_from_slice(&[timestamp_ms, value]);
            self.len += 1;
        }
    }

    pub fn push(&mut self, channel_key: &str, timestamp_ms: f64, value: f64) {
        let slot = self.slot(channel_key);
        self.push_to(slot, timestamp_ms, value);
    }

    /// The number of retained samples across all channels.
    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Appends a later batch; each channel's samples stay in order.
    pub fn append(&mut self, other: ChannelSamples) {
        if self.series.is_empty() {
            *self = other;
            return;
        }
        for series in other.series {
            let slot = self.slot(&series.channel_key);
            self.series[slot].numbers.extend_from_slice(&series.numbers);
        }
        self.len += other.len;
    }

    pub fn into_series(self) -> Vec<ChannelSeries> {
        self.series
            .into_iter()
            .filter(|series| !series.numbers.is_empty())
            .collect()
    }
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/samples.rs"]
pub(crate) mod tests;
