use super::*;

pub(in crate::session) struct DecodedFrame {
    pub generation: u64,
    pub delivery_id: u64,
    pub session_id: String,
    pub peer_id: Option<String>,
    pub peer_addr: Option<String>,
    pub channels: Vec<(String, Vec<f64>)>,
}

struct Reader<'a> {
    frame: &'a [u8],
    cursor: usize,
}

impl Reader<'_> {
    fn u32(&mut self) -> u32 {
        let value =
            u32::from_le_bytes(self.frame[self.cursor..self.cursor + 4].try_into().unwrap());
        self.cursor += 4;
        value
    }
    fn u64(&mut self) -> u64 {
        let value =
            u64::from_le_bytes(self.frame[self.cursor..self.cursor + 8].try_into().unwrap());
        self.cursor += 8;
        value
    }
    fn string(&mut self) -> Option<String> {
        let length = self.u32();
        if length == u32::MAX {
            return None;
        }
        let end = self.cursor + length as usize;
        let value = std::str::from_utf8(&self.frame[self.cursor..end])
            .unwrap()
            .to_string();
        self.cursor = end;
        Some(value)
    }
}

/// Independent reader for the documented layout, used to check the encoder.
pub(in crate::session) fn decode_frame(frame: &[u8]) -> DecodedFrame {
    assert_eq!(&frame[..4], SAMPLE_FRAME_MAGIC);
    let mut reader = Reader { frame, cursor: 4 };
    let data_offset = reader.u32() as usize;
    assert_eq!(data_offset % 8, 0, "numeric data must be Float64-aligned");
    let generation = reader.u64();
    let delivery_id = reader.u64();
    let channel_count = reader.u32();
    let session_id = reader.string().unwrap();
    let peer_id = reader.string();
    let peer_addr = reader.string();
    let counts = (0..channel_count)
        .map(|_| (reader.string().unwrap(), reader.u32() as usize))
        .collect::<Vec<_>>();
    assert!(reader.cursor <= data_offset);
    assert!(frame[reader.cursor..data_offset]
        .iter()
        .all(|byte| *byte == 0));
    let mut values = frame[data_offset..]
        .chunks_exact(8)
        .map(|bytes| f64::from_le_bytes(bytes.try_into().unwrap()));
    let channels = counts
        .into_iter()
        .map(|(key, count)| (key, values.by_ref().take(count * 2).collect::<Vec<_>>()))
        .collect::<Vec<_>>();
    assert!(values.next().is_none(), "frame has trailing numbers");
    DecodedFrame {
        generation,
        delivery_id,
        session_id,
        peer_id,
        peer_addr,
        channels,
    }
}

#[test]
fn frames_respect_the_sample_limit_and_continue_long_channels() {
    let groups = vec![
        ChannelSeries {
            channel_key: "a".into(),
            numbers: (0..10).flat_map(|i| [i as f64, i as f64 * 10.0]).collect(),
        },
        ChannelSeries {
            channel_key: "b".into(),
            numbers: vec![100.0, 1.0],
        },
    ];
    let frames = split_frames(&groups, 4);
    let shape = frames
        .iter()
        .map(|frame| {
            frame
                .iter()
                .map(|(key, numbers)| (*key, numbers.len() / 2))
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    assert_eq!(
        shape,
        vec![vec![("a", 4)], vec![("a", 4)], vec![("a", 2), ("b", 1)],]
    );
    let a = frames
        .iter()
        .flatten()
        .filter(|(key, _)| *key == "a")
        .flat_map(|(_, numbers)| numbers.iter().copied())
        .collect::<Vec<_>>();
    assert_eq!(a, groups[0].numbers);
    assert!(split_frames(&[], 4).is_empty());
}

#[test]
fn encoded_frames_carry_identity_and_aligned_exact_numbers() {
    let peer = TransportPeer {
        id: "udp-1".into(),
        addr: "192.168.1.5:14550".into(),
    };
    let temperature = [1_700_000_000_000.001, -0.0, 2.5, f64::MIN_POSITIVE];
    for (peer, key) in [(Some(&peer), "peer:udp-1:温度"), (None, "x")] {
        let frame = encode_frame(
            &SampleFrameHeader {
                session_id: "session-1",
                generation: 7,
                delivery_id: u64::from(u32::MAX) + 3,
                peer,
            },
            &[(key, &temperature), ("empty", &[])],
        );
        let decoded = decode_frame(&frame);
        assert_eq!(decoded.generation, 7);
        assert_eq!(decoded.delivery_id, u64::from(u32::MAX) + 3);
        assert_eq!(decoded.session_id, "session-1");
        assert_eq!(
            decoded.peer_id.as_deref(),
            peer.map(|peer| peer.id.as_str())
        );
        assert_eq!(
            decoded.peer_addr.as_deref(),
            peer.map(|peer| peer.addr.as_str())
        );
        assert_eq!(decoded.channels[0].0, key);
        assert_eq!(
            decoded.channels[0]
                .1
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>(),
            temperature
                .iter()
                .map(|value| value.to_bits())
                .collect::<Vec<_>>()
        );
        assert_eq!(decoded.channels[1], ("empty".to_string(), vec![]));
    }
}
