use super::*;
use crate::cdc_firmware::test_support::{client, reply};

#[test]
fn get_info_matches_the_documented_wire_vector() {
    assert_eq!(
        encode(1, 1, 0, &[]).unwrap(),
        [
            0x46, 0x57, 0x55, 0x50, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x27, 0x4d,
            0x8f, 0x1c,
        ]
    );
    assert_eq!(crc32fast::hash(b"123456789"), 0xcbf43926);
    assert_eq!(crc32fast::hash(b""), 0);
}

#[test]
fn a_discovery_probe_returns_to_enumeration_after_one_short_attempt() {
    let (mut client, writes, clock) = client(|_, _| Ok(Vec::new()));
    let timeout = Duration::from_millis(350);
    let result = client.probe_info(timeout, &AtomicBool::new(false));
    assert!(result.is_err());
    assert_eq!(*writes.borrow(), vec![encode(GET_INFO, 1, 0, &[]).unwrap()]);
    assert_eq!(clock.borrow().elapsed, timeout);
    assert_eq!(clock.borrow().retry_delays, 0);
}

#[test]
fn decoder_recovers_from_noise_bad_headers_and_fragmented_concatenated_frames() {
    let mut bad = encode(0x83, 3, 7, b"bad").unwrap();
    bad[20] ^= 1;
    let good = encode(0x83, 4, 9, b"part FWUP embedded payload").unwrap();
    let all = [b"noiseFW".to_vec(), bad, good.clone(), good].concat();
    let mut decoder = Decoder::default();
    let mut frames = Vec::new();
    for byte in all {
        decoder.bytes.push(byte);
        while let Some(frame) = decoder.next() {
            frames.push(frame);
        }
    }
    assert_eq!(frames.len(), 2);
    assert!(frames.iter().all(|frame| frame.sequence == 4
        && frame.valid_payload
        && frame.payload == b"part FWUP embedded payload"));
}

#[test]
fn ignores_old_commands_sequences_versions_and_transfer_ids() {
    let (mut client, writes, _) = client(|request, _| {
        let valid = reply(request, 7, 0, 2, 1024);
        let payload = &valid[24..];
        let mut version = valid.clone();
        version[4] = 2;
        let crc = crc32fast::hash(&version[..20]);
        version[20..24].copy_from_slice(&crc.to_le_bytes());
        Ok([
            encode(0x82, 1, 7, payload).unwrap(),
            encode(0x83, 99, 7, payload).unwrap(),
            encode(0x83, 1, 99, payload).unwrap(),
            version,
            valid,
        ]
        .concat())
    });
    let response = client
        .request(DATA, 7, b"test", &AtomicBool::new(false))
        .unwrap();
    assert_eq!(response.next_offset, 1024);
    assert_eq!(writes.borrow().len(), 1);
}

#[test]
fn retries_corruption_and_protocol_errors_with_identical_frames_after_600_ms() {
    for corrupt in [false, true] {
        let (mut client, writes, clock) = client(move |request, attempt| {
            let mut frame = reply(
                request,
                7,
                if attempt == 1 && !corrupt { 1 } else { 0 },
                2,
                4,
            );
            if attempt == 1 && corrupt {
                frame[24] ^= 1;
            }
            Ok(frame)
        });
        assert_eq!(
            client
                .request(DATA, 7, b"test", &AtomicBool::new(false))
                .unwrap()
                .status,
            0
        );
        let writes = writes.borrow();
        assert_eq!(writes.len(), 2);
        assert_eq!(writes[0], writes[1]);
        assert_eq!(clock.borrow().retry_delays, 1);
        assert_eq!(u32_at(&writes[0], 16), crc32fast::hash(b"test"));
    }
}

#[test]
fn retries_short_writes_and_limits_timeout_attempts() {
    let (mut client, writes, clock) = client(|request, _| Ok(reply(request, 7, 0, 2, 4)));
    client.port.short_writes = 1;
    client
        .request(DATA, 7, b"test", &AtomicBool::new(false))
        .unwrap();
    assert_eq!(writes.borrow().len(), 2);
    assert_eq!(clock.borrow().retry_delays, 1);
    for (command, timeout) in [(GET_INFO, 2), (DATA, 30), (END, 30)] {
        let (mut client, writes, clock) =
            crate::cdc_firmware::test_support::client(|_, _| Ok(Vec::new()));
        assert!(client
            .request(command, 7, &[], &AtomicBool::new(false))
            .is_err());
        assert_eq!(writes.borrow().len(), 3);
        assert_eq!(
            clock.borrow().elapsed,
            Duration::from_millis(timeout * 3000 + 1200)
        );
        assert!(writes.borrow().windows(2).all(|pair| pair[0] == pair[1]));
    }
}

#[test]
fn business_errors_are_not_retried_and_get_info_failure_has_no_extended_payload() {
    let (mut client, writes, _) = client(|request, _| Ok(reply(request, 18, 5, 2, 512)));
    assert!(matches!(
        client.get_info(&AtomicBool::new(false)),
        Err(Error::Device { status: 5, .. })
    ));
    assert_eq!(writes.borrow().len(), 1);
}

#[test]
fn sequence_wraps_as_uint32_and_data_crc_includes_offset() {
    let (mut client, writes, _) = client(|request, _| Ok(reply(request, 7, 0, 2, 1)));
    client.sequence = u32::MAX;
    let payload = [1024u32.to_le_bytes().to_vec(), vec![0, 4, 8]].concat();
    for _ in 0..2 {
        client
            .request(DATA, 7, &payload, &AtomicBool::new(false))
            .unwrap();
    }
    let writes = writes.borrow();
    assert_eq!(u32_at(&writes[0], 8), u32::MAX);
    assert_eq!(u32_at(&writes[1], 8), 0);
    assert_eq!(u32_at(&writes[0], 16), crc32fast::hash(&payload));
}

#[test]
fn discovery_probes_never_contain_the_px4_end_of_command_byte() {
    let mut sequence = 1;
    for _ in 0..2000 {
        let (used, frame) = probe_frame(sequence).unwrap();
        assert!(used >= sequence || sequence > u32::MAX - 1000);
        assert!(
            !frame.contains(&PX4_EOC),
            "sequence {used} frame {frame:02x?}"
        );
        assert_eq!(&frame[..4], b"FWUP");
        assert_eq!(frame[5], GET_INFO);
        sequence = used.wrapping_add(1);
    }
}
