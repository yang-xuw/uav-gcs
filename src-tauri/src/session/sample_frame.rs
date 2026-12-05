//! Binary IPC frames for numeric channel samples.
//!
//! A JSON sample object costs about 145 bytes, and the WebView has to evaluate it
//! as script on its UI thread. A frame groups one protocol output by channel and
//! carries little-endian Float64 timestamp/value pairs, which the frontend appends
//! to its sample chunks without creating an object per sample.
//!
//! Layout, with little-endian integers:
//!
//! | Offset | Field |
//! | --- | --- |
//! | 0 | magic `UGNS` |
//! | 4 | u32 byte offset of the numeric data, a multiple of 8 |
//! | 8 | u64 connection generation |
//! | 16 | u64 delivery ID |
//! | 24 | u32 channel count |
//! | 28 | session ID, peer ID, peer address, then each channel key with its u32 sample count |
//! | data offset | for each channel in header order: f64 `timestamp_ms`, f64 `value` pairs |
//!
//! A string is a u32 UTF-8 byte length followed by its bytes. An absent optional
//! string has the length `u32::MAX`.

use crate::protocol::ChannelSeries;
use crate::transport::TransportPeer;

pub(super) const SAMPLE_FRAME_MAGIC: &[u8; 4] = b"UGNS";
/// Samples per frame: 1 MiB of numbers, well below the per-worker delivery credit.
pub(super) const SAMPLE_FRAME_LIMIT: usize = 65_536;
const FIXED_HEADER_BYTES: usize = 28;
const ABSENT_STRING: u32 = u32::MAX;

/// A frame's channel slices: (channel key, interleaved pairs).
pub(super) type FrameChannels<'a> = Vec<(&'a str, &'a [f64])>;

pub(super) struct SampleFrameHeader<'a> {
    pub session_id: &'a str,
    pub generation: u64,
    pub delivery_id: u64,
    pub peer: Option<&'a TransportPeer>,
}

/// Splits channel series into frames of at most `limit` samples. A long channel
/// continues in the next frame, so the frontend still receives its samples in order.
pub(super) fn split_frames(series: &[ChannelSeries], limit: usize) -> Vec<FrameChannels<'_>> {
    assert!(limit > 0, "sample frames need room for at least one sample");
    let mut frames = Vec::new();
    let mut current: FrameChannels<'_> = Vec::new();
    let mut room = limit;
    for channel in series {
        let mut rest = channel.numbers.as_slice();
        while !rest.is_empty() {
            if room == 0 {
                frames.push(std::mem::take(&mut current));
                room = limit;
            }
            let count = (rest.len() / 2).min(room);
            let (head, tail) = rest.split_at(count * 2);
            current.push((channel.channel_key.as_str(), head));
            rest = tail;
            room -= count;
        }
    }
    if !current.is_empty() {
        frames.push(current);
    }
    frames
}

pub(super) fn encode_frame(header: &SampleFrameHeader<'_>, channels: &[(&str, &[f64])]) -> Vec<u8> {
    let peer_id = header.peer.map(|peer| peer.id.as_str());
    let peer_addr = header.peer.map(|peer| peer.addr.as_str());
    let string_bytes = |value: Option<&str>| 4 + value.map_or(0, str::len);
    let header_bytes = FIXED_HEADER_BYTES
        + string_bytes(Some(header.session_id))
        + string_bytes(peer_id)
        + string_bytes(peer_addr)
        + channels
            .iter()
            .map(|(key, _)| string_bytes(Some(key)) + 4)
            .sum::<usize>();
    // Float64Array views require an 8-byte aligned offset.
    let data_offset = header_bytes.next_multiple_of(8);
    let value_count = channels
        .iter()
        .map(|(_, numbers)| numbers.len())
        .sum::<usize>();

    let mut frame = Vec::with_capacity(data_offset + value_count * 8);
    frame.extend_from_slice(SAMPLE_FRAME_MAGIC);
    put_u32(&mut frame, data_offset);
    frame.extend_from_slice(&header.generation.to_le_bytes());
    frame.extend_from_slice(&header.delivery_id.to_le_bytes());
    put_u32(&mut frame, channels.len());
    put_string(&mut frame, Some(header.session_id));
    put_string(&mut frame, peer_id);
    put_string(&mut frame, peer_addr);
    for (key, numbers) in channels {
        put_string(&mut frame, Some(key));
        put_u32(&mut frame, numbers.len() / 2);
    }
    frame.resize(data_offset, 0);
    for value in channels.iter().flat_map(|(_, numbers)| numbers.iter()) {
        frame.extend_from_slice(&value.to_le_bytes());
    }
    frame
}

fn put_u32(frame: &mut Vec<u8>, value: usize) {
    let value = u32::try_from(value).expect("sample frame field exceeds u32");
    frame.extend_from_slice(&value.to_le_bytes());
}

fn put_string(frame: &mut Vec<u8>, value: Option<&str>) {
    match value {
        Some(value) => {
            put_u32(frame, value.len());
            frame.extend_from_slice(value.as_bytes());
        }
        None => frame.extend_from_slice(&ABSENT_STRING.to_le_bytes()),
    }
}

#[cfg(test)]
#[path = "../../../test/rust/session/sample_frame.rs"]
pub(super) mod tests;
