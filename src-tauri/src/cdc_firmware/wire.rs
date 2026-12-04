use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::package::{u32_at, u64_at};
use super::types::DeviceInfo;
use super::{Error, Result};

pub const GET_INFO: u8 = 1;
pub const BEGIN: u8 = 2;
pub const DATA: u8 = 3;
pub const END: u8 = 4;
pub const ABORT: u8 = 5;
pub const REBOOT: u8 = 6;
pub const RETRY_DELAY: Duration = Duration::from_millis(600);
const HEADER_SIZE: usize = 24;

pub(super) fn encode(
    command: u8,
    sequence: u32,
    transfer_id: u32,
    payload: &[u8],
) -> Result<Vec<u8>> {
    let size = u16::try_from(payload.len())
        .map_err(|_| Error::Invalid("FWUP payload exceeds 65535 bytes".into()))?;
    let mut frame = Vec::with_capacity(HEADER_SIZE + payload.len());
    frame.extend_from_slice(b"FWUP");
    frame.extend_from_slice(&[1, command]);
    frame.extend_from_slice(&size.to_le_bytes());
    frame.extend_from_slice(&sequence.to_le_bytes());
    frame.extend_from_slice(&transfer_id.to_le_bytes());
    frame.extend_from_slice(&crc32fast::hash(payload).to_le_bytes());
    frame.extend_from_slice(&crc32fast::hash(&frame).to_le_bytes());
    frame.extend_from_slice(payload);
    Ok(frame)
}

/// PX4 bootloader end-of-command byte. Every PX4 command, including chip erase,
/// runs only after this byte, so a probe without it cannot act on a PX4 board.
const PX4_EOC: u8 = 0x20;

/// A GET_INFO frame safe to send to an unknown serial port. Discovery probes
/// every candidate port, which may be a PX4 bootloader, so the sequence number
/// is advanced until neither it nor the header CRC contains the PX4 EOC byte.
pub(super) fn probe_frame(first_sequence: u32) -> Result<(u32, Vec<u8>)> {
    let mut sequence = first_sequence;
    loop {
        let frame = encode(GET_INFO, sequence, 0, &[])?;
        if !frame.contains(&PX4_EOC) {
            return Ok((sequence, frame));
        }
        sequence = sequence.wrapping_add(1);
    }
}

#[derive(Default)]
struct Decoder {
    bytes: Vec<u8>,
}

struct Frame {
    version: u8,
    command: u8,
    sequence: u32,
    transfer_id: u32,
    valid_payload: bool,
    payload: Vec<u8>,
}

impl Decoder {
    fn next(&mut self) -> Option<Frame> {
        loop {
            let start = self.bytes.windows(4).position(|window| window == b"FWUP");
            let Some(start) = start else {
                self.bytes.drain(..self.bytes.len().saturating_sub(3));
                return None;
            };
            self.bytes.drain(..start);
            if self.bytes.len() < HEADER_SIZE {
                return None;
            }
            if crc32fast::hash(&self.bytes[..20]) != u32_at(&self.bytes, 20) {
                self.bytes.drain(..1);
                continue;
            }
            let size = u16::from_le_bytes(self.bytes[6..8].try_into().unwrap()) as usize;
            if self.bytes.len() < HEADER_SIZE + size {
                return None;
            }
            let payload = self.bytes[HEADER_SIZE..HEADER_SIZE + size].to_vec();
            let frame = Frame {
                version: self.bytes[4],
                command: self.bytes[5],
                sequence: u32_at(&self.bytes, 8),
                transfer_id: u32_at(&self.bytes, 12),
                valid_payload: crc32fast::hash(&payload) == u32_at(&self.bytes, 16),
                payload,
            };
            self.bytes.drain(..HEADER_SIZE + size);
            return Some(frame);
        }
    }
}

#[derive(Debug)]
pub struct Reply {
    pub transfer_id: u32,
    pub status: u32,
    pub state: u32,
    pub next_offset: u32,
    pub payload: Vec<u8>,
}
impl Reply {
    pub fn check(&self) -> Result<()> {
        if self.status == 0 {
            Ok(())
        } else {
            Err(Error::Device {
                status: self.status,
                state: self.state,
                next_offset: self.next_offset,
            })
        }
    }
}

pub trait Clock {
    fn now(&self) -> Duration;
    fn sleep(&mut self, duration: Duration);
}
pub struct SystemClock(Instant);
impl Clock for SystemClock {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

pub struct Client<P, C = SystemClock> {
    port: P,
    clock: C,
    decoder: Decoder,
    sequence: u32,
}
impl<P: Read + Write> Client<P> {
    pub fn new(port: P) -> Self {
        Self::with_clock(port, SystemClock(Instant::now()))
    }
}
impl<P: Read + Write, C: Clock> Client<P, C> {
    pub fn with_clock(port: P, clock: C) -> Self {
        Self {
            port,
            clock,
            decoder: Decoder::default(),
            sequence: 1,
        }
    }

    pub fn quiet(&mut self) {
        self.clock.sleep(RETRY_DELAY);
        self.decoder.bytes.clear();
    }

    pub fn request(
        &mut self,
        command: u8,
        transfer_id: u32,
        payload: &[u8],
        cancel: &AtomicBool,
    ) -> Result<Reply> {
        let sequence = self.sequence;
        self.sequence = sequence.wrapping_add(1);
        let frame = encode(command, sequence, transfer_id, payload)?;
        let timeout = Duration::from_secs(if matches!(command, BEGIN | DATA | END) {
            30
        } else {
            2
        });
        for attempt in 0..3 {
            if attempt > 0 {
                self.quiet();
            }
            let result = self.exchange(&frame, command, sequence, transfer_id, timeout);
            match result {
                Ok(reply) => return Ok(reply),
                Err(error)
                    if !error.transport_failure()
                        || attempt == 2
                        || cancel.load(Ordering::SeqCst) =>
                {
                    return Err(error)
                }
                Err(_) => {}
            }
        }
        unreachable!()
    }

    pub fn probe_info(&mut self, timeout: Duration, cancel: &AtomicBool) -> Result<DeviceInfo> {
        if cancel.load(Ordering::SeqCst) {
            return Err(Error::Cancelled);
        }
        let (sequence, frame) = probe_frame(self.sequence)?;
        self.sequence = sequence.wrapping_add(1);
        let reply = self.exchange(&frame, GET_INFO, sequence, 0, timeout)?;
        Self::decode_info(reply)
    }

    fn exchange(
        &mut self,
        bytes: &[u8],
        command: u8,
        sequence: u32,
        transfer_id: u32,
        timeout: Duration,
    ) -> Result<Reply> {
        if self.port.write(bytes)? != bytes.len() {
            return Err(Error::Protocol(
                "Short CDC write; the entire frame must be retried".into(),
            ));
        }
        let deadline = self.clock.now() + timeout;
        let mut input = [0; 512];
        loop {
            while let Some(frame) = self.decoder.next() {
                if frame.version != 1
                    || frame.command != (command | 0x80)
                    || frame.sequence != sequence
                    || (!matches!(command, GET_INFO | BEGIN) && frame.transfer_id != transfer_id)
                {
                    continue;
                }
                if !frame.valid_payload {
                    return Err(Error::Protocol(
                        "FWUP response payload CRC32 does not match".into(),
                    ));
                }
                if frame.payload.len() < 12 || frame.payload.len() > 144 {
                    return Err(Error::Protocol("Invalid FWUP response length".into()));
                }
                let status = u32_at(&frame.payload, 0);
                let expected_size = if command == GET_INFO && status == 0 {
                    144
                } else {
                    12
                };
                if frame.payload.len() != expected_size {
                    return Err(Error::Protocol(format!(
                        "Expected a {expected_size}-byte FWUP response"
                    )));
                }
                if command == GET_INFO
                    && status == 0
                    && u32_at(&frame.payload, 48) != frame.transfer_id
                {
                    return Err(Error::Protocol("GET_INFO transfer IDs disagree".into()));
                }
                if status == 1 {
                    return Err(Error::Protocol(
                        "Device rejected the FWUP frame CRC or format".into(),
                    ));
                }
                return Ok(Reply {
                    transfer_id: frame.transfer_id,
                    status,
                    state: u32_at(&frame.payload, 4),
                    next_offset: u32_at(&frame.payload, 8),
                    payload: frame.payload,
                });
            }
            if self.clock.now() >= deadline {
                return Err(Error::Io(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    format!("No FWUP response to command {command:#04x}, sequence {sequence}"),
                )));
            }
            match self.port.read(&mut input) {
                Ok(0) => return Err(Error::Io(std::io::ErrorKind::UnexpectedEof.into())),
                Ok(count) => self.decoder.bytes.extend_from_slice(&input[..count]),
                Err(error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::TimedOut
                            | std::io::ErrorKind::WouldBlock
                            | std::io::ErrorKind::Interrupted
                    ) =>
                {
                    self.clock.sleep(Duration::from_millis(1))
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    pub fn get_info(&mut self, cancel: &AtomicBool) -> Result<DeviceInfo> {
        Self::decode_info(self.request(GET_INFO, 0, &[], cancel)?)
    }

    fn decode_info(reply: Reply) -> Result<DeviceInfo> {
        reply.check()?;
        let bytes = &reply.payload;
        Ok(DeviceInfo {
            state: reply.state,
            next_offset: reply.next_offset,
            target_id: u32_at(bytes, 12),
            hardware_revision: u32_at(bytes, 16),
            bootloader_version: u32_at(bytes, 20),
            flags: u32_at(bytes, 24),
            payload_capacity: u32_at(bytes, 28),
            maximum_chunk_size: u32_at(bytes, 32),
            flash_write_alignment: u32_at(bytes, 36),
            active_source: u32_at(bytes, 40),
            boot_session_id: u32_at(bytes, 44),
            transfer_id: reply.transfer_id,
            active_payload_size: u32_at(bytes, 52),
            active_firmware_version: u64_at(bytes, 56),
            active_payload_sha256: bytes[64..96].try_into().unwrap(),
            installed_payload_size: u32_at(bytes, 96),
            installed_firmware_version: u64_at(bytes, 104),
            installed_payload_sha256: bytes[112..144].try_into().unwrap(),
        })
    }
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/wire.rs"]
mod tests;
