use super::*;

/// A sample as parser tests inspect it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Sample<'a> {
    pub channel_key: &'a str,
    pub timestamp_ms: f64,
    pub value: f64,
}

/// The frontend's `ChannelSample` shape, for Rust-generated TypeScript fixtures.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrontendSample {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    pub timestamp_ms: f64,
    pub channel_key: String,
    pub value: f64,
}

impl ChannelSamples {
    /// Every sample, grouped by channel in first-appearance order.
    pub(crate) fn samples(&self) -> Vec<Sample<'_>> {
        self.series
            .iter()
            .flat_map(|series| {
                series.numbers.chunks_exact(2).map(|pair| Sample {
                    channel_key: &series.channel_key,
                    timestamp_ms: pair[0],
                    value: pair[1],
                })
            })
            .collect()
    }

    /// One channel's `(timestamp_ms, value)` pairs.
    pub(crate) fn pairs(&self, channel_key: &str) -> Vec<(f64, f64)> {
        self.samples()
            .into_iter()
            .filter(|sample| sample.channel_key == channel_key)
            .map(|sample| (sample.timestamp_ms, sample.value))
            .collect()
    }
}

#[test]
fn groups_channels_in_first_appearance_order_and_keeps_push_order() {
    let mut samples = ChannelSamples::default();
    samples.push("b", 1.0, 10.0);
    samples.push("a", 1.0, 20.0);
    samples.push("b", 1.0, 11.0);
    let slot = samples.slot("a");
    samples.push_to(slot, 0.5, 21.0);

    assert_eq!(samples.len(), 4);
    assert_eq!(
        samples.into_series(),
        vec![
            ChannelSeries {
                channel_key: "b".into(),
                numbers: vec![1.0, 10.0, 1.0, 11.0],
            },
            ChannelSeries {
                channel_key: "a".into(),
                numbers: vec![1.0, 20.0, 0.5, 21.0],
            },
        ]
    );
}

#[test]
fn drops_samples_that_cannot_be_plotted() {
    let mut samples = ChannelSamples::default();
    samples.push("v", f64::NAN, 1.0);
    samples.push("v", 1.0, f64::INFINITY);
    samples.push("empty", 2.0, f64::NAN);
    samples.push("v", 3.0, -0.0);

    assert_eq!(samples.len(), 1);
    assert!(!samples.is_empty());
    let series = samples.into_series();
    assert_eq!(series.len(), 1);
    assert_eq!(series[0].numbers, vec![3.0, -0.0]);
    assert!(series[0].numbers[1].is_sign_negative());
}

#[test]
fn appending_a_later_batch_continues_each_channel() {
    let mut first = ChannelSamples::default();
    first.push("a", 1.0, 1.0);
    first.push("b", 1.0, 2.0);
    let mut second = ChannelSamples::default();
    second.push("c", 2.0, 3.0);
    second.push("a", 2.0, 4.0);

    first.append(second);
    assert_eq!(first.len(), 4);
    let flattened = first
        .samples()
        .iter()
        .map(|sample| (sample.channel_key, sample.timestamp_ms, sample.value))
        .collect::<Vec<_>>();
    assert_eq!(
        flattened,
        vec![
            ("a", 1.0, 1.0),
            ("a", 2.0, 4.0),
            ("b", 1.0, 2.0),
            ("c", 2.0, 3.0)
        ]
    );

    let mut empty = ChannelSamples::default();
    empty.append(first);
    assert_eq!(empty.len(), 4);
    assert_eq!(empty.pairs("a"), vec![(1.0, 1.0), (2.0, 4.0)]);
}
