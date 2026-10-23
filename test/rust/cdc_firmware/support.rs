use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::rc::Rc;
use std::time::Duration;

use super::package::{u32_at, Package};
use super::types::DeviceInfo;
use super::wire::{encode, Client, Clock, RETRY_DELAY};
use sha2::{Digest, Sha256};
use std::sync::atomic::AtomicBool;

pub fn package(body: &[u8]) -> Package {
    let mut header = [0; 512];
    header[..4].copy_from_slice(b"FWPK");
    header[4..6].copy_from_slice(&1u16.to_le_bytes());
    header[6..8].copy_from_slice(&512u16.to_le_bytes());
    for (offset, value) in [
        (12, 1919u32),
        (16, 1),
        (20, 1),
        (32, body.len() as u32),
        (36, crc32fast::hash(body)),
    ] {
        header[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    header[24..32].copy_from_slice(&42u64.to_le_bytes());
    header[48..80].copy_from_slice(&Sha256::digest(body));
    fix_header_crc(&mut header);
    Package::from_parts(header, body.to_vec(), "test.pkg".into()).unwrap()
}
pub fn fix_header_crc(header: &mut [u8; 512]) {
    let crc = crc32fast::hash(&header[..508]);
    header[508..].copy_from_slice(&crc.to_le_bytes());
}
pub fn reply(request: &[u8], transfer: u32, status: u32, state: u32, next: u32) -> Vec<u8> {
    let payload: Vec<u8> = [status, state, next]
        .into_iter()
        .flat_map(u32::to_le_bytes)
        .collect();
    encode(request[5] | 0x80, u32_at(request, 8), transfer, &payload).unwrap()
}
pub fn info_payload(package: &Package, transfer: u32, state: u32, next: u32) -> Vec<u8> {
    let mut bytes = vec![0; 144];
    for (offset, value) in [
        (4, state),
        (8, next),
        (12, 1919),
        (16, 1),
        (20, 1),
        (
            24,
            if state == 6 {
                1
            } else if transfer != 0 {
                2
            } else {
                0
            },
        ),
        (28, 2 * 1024 * 1024),
        (32, 1024),
        (36, 32),
        (40, 2),
        (44, 77),
        (48, transfer),
        (52, package.info.payload_size),
    ] {
        bytes[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    bytes[56..64].copy_from_slice(&package.info.firmware_version.to_le_bytes());
    bytes[64..96].copy_from_slice(&package.info.payload_sha256);
    if state == 6 {
        bytes[96..100].copy_from_slice(&package.info.payload_size.to_le_bytes());
        bytes[104..112].copy_from_slice(&package.info.firmware_version.to_le_bytes());
        bytes[112..144].copy_from_slice(&package.info.payload_sha256);
    }
    bytes
}
pub fn device(package: &Package) -> DeviceInfo {
    let bytes = info_payload(package, 0, 0, 0);
    let (mut client, _, _) =
        client(move |request, _| Ok(encode(0x81, u32_at(request, 8), 0, &bytes).unwrap()));
    client.get_info(&AtomicBool::new(false)).unwrap()
}

#[derive(Default)]
pub struct ClockState {
    pub elapsed: Duration,
    pub retry_delays: usize,
}
pub struct TestClock(pub Rc<RefCell<ClockState>>);
impl Clock for TestClock {
    fn now(&self) -> Duration {
        self.0.borrow().elapsed
    }
    fn sleep(&mut self, duration: Duration) {
        let mut state = self.0.borrow_mut();
        state.elapsed += duration;
        if duration == RETRY_DELAY {
            state.retry_delays += 1;
        }
    }
}
type Responder = Box<dyn FnMut(&[u8], usize) -> io::Result<Vec<u8>>>;
pub struct TestPort {
    pub writes: Rc<RefCell<Vec<Vec<u8>>>>,
    pub read_size: usize,
    pub short_writes: usize,
    input: VecDeque<u8>,
    responder: Responder,
}
impl Read for TestPort {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if self.input.is_empty() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        let count = output.len().min(self.input.len()).min(self.read_size);
        for value in &mut output[..count] {
            *value = self.input.pop_front().unwrap();
        }
        Ok(count)
    }
}
impl Write for TestPort {
    fn write(&mut self, input: &[u8]) -> io::Result<usize> {
        self.writes.borrow_mut().push(input.to_vec());
        if self.short_writes > 0 {
            self.short_writes -= 1;
            return Ok(input.len() / 2);
        }
        let response = (self.responder)(input, self.writes.borrow().len())?;
        self.input.extend(response);
        Ok(input.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
pub fn client(
    responder: impl FnMut(&[u8], usize) -> io::Result<Vec<u8>> + 'static,
) -> (
    Client<TestPort, TestClock>,
    Rc<RefCell<Vec<Vec<u8>>>>,
    Rc<RefCell<ClockState>>,
) {
    let writes = Rc::new(RefCell::new(Vec::new()));
    let clock = Rc::new(RefCell::new(ClockState::default()));
    let port = TestPort {
        writes: writes.clone(),
        input: VecDeque::new(),
        responder: Box::new(responder),
        read_size: 7,
        short_writes: 0,
    };
    (
        Client::with_clock(port, TestClock(clock.clone())),
        writes,
        clock,
    )
}
