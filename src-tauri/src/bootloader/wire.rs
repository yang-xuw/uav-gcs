//! PX4 bootloader wire commands, replies, and CRC.
use super::BootloaderError;
use serialport::SerialPort;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use std::time::Duration;

pub(super) const PROTO_INSYNC: u8 = 0x12;
pub(super) const PROTO_OK: u8 = 0x10;
pub(super) const PROTO_FAILED: u8 = 0x11;
pub(super) const PROTO_INVALID: u8 = 0x13;
pub(super) const PROTO_BAD_SILICON_REV: u8 = 0x14;
pub(super) const PROTO_EOC: u8 = 0x20;

pub(super) const PROTO_GET_SYNC: u8 = 0x21;
pub(super) const PROTO_GET_DEVICE: u8 = 0x22;
pub(super) const PROTO_CHIP_ERASE: u8 = 0x23;
pub(super) const PROTO_PROG_MULTI: u8 = 0x27;
pub(super) const PROTO_GET_CRC: u8 = 0x29;
pub(super) const PROTO_BOOT: u8 = 0x30;

pub(super) const INFO_BL_REV: u8 = 1;
pub(super) const INFO_BOARD_ID: u8 = 2;
pub(super) const INFO_BOARD_REV: u8 = 3;
pub(super) const INFO_FLASH_SIZE: u8 = 4;

pub(super) const PROG_MULTI_MAX: usize = 64;
// --- CRC32 ---

static CRC32_TABLE: OnceLock<[u32; 256]> = OnceLock::new();

fn build_crc32_table() -> [u32; 256] {
    let mut table = [0u32; 256];
    for (i, entry) in table.iter_mut().enumerate() {
        let mut c = i as u32;
        for _ in 0..8 {
            if c & 1 != 0 {
                c = (c >> 1) ^ 0xEDB88320;
            } else {
                c >>= 1;
            }
        }
        *entry = c;
    }
    table
}

fn crc32_table() -> &'static [u32; 256] {
    CRC32_TABLE.get_or_init(build_crc32_table)
}

pub(super) fn px4_crc32_update(data: &[u8], state: u32) -> u32 {
    let table = crc32_table();
    let mut c = state;
    for &b in data {
        c = table[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    c
}

pub(super) fn px4_crc32_fill_ff(count: usize, state: u32) -> u32 {
    const BLOCK: [u8; 4096] = [0xFF; 4096];
    let mut remaining = count;
    let mut c = state;
    while remaining > 0 {
        let n = remaining.min(4096);
        c = px4_crc32_update(&BLOCK[..n], c);
        remaining -= n;
    }
    c
}

// --- Serial helpers ---

pub(super) fn open_port(
    port_name: &str,
    baud: u32,
    timeout: Duration,
) -> Result<Box<dyn SerialPort>, BootloaderError> {
    Ok(serialport::new(port_name, baud)
        .data_bits(serialport::DataBits::Eight)
        .flow_control(serialport::FlowControl::None)
        .parity(serialport::Parity::None)
        .stop_bits(serialport::StopBits::One)
        .timeout(timeout)
        .open()?)
}

pub(super) fn read_exact(port: &mut dyn SerialPort, buf: &mut [u8]) -> Result<(), BootloaderError> {
    let mut offset = 0;
    while offset < buf.len() {
        let n = port.read(&mut buf[offset..])?;
        if n == 0 {
            return Err(BootloaderError::Protocol("read returned 0 bytes".into()));
        }
        offset += n;
    }
    Ok(())
}

pub(super) fn expect_ok(port: &mut dyn SerialPort) -> Result<(), BootloaderError> {
    let mut resp = [0u8; 2];
    read_exact(port, &mut resp)?;

    if resp[0] != PROTO_INSYNC {
        return Err(BootloaderError::Protocol(unexpected_sync_byte_message(
            resp[0],
        )));
    }

    match resp[1] {
        PROTO_OK => Ok(()),
        PROTO_BAD_SILICON_REV => Err(BootloaderError::Protocol("bad silicon revision".into())),
        PROTO_FAILED => Err(BootloaderError::Protocol("PROTO_FAILED".into())),
        PROTO_INVALID => Err(BootloaderError::Protocol("PROTO_INVALID".into())),
        other => Err(BootloaderError::Protocol(format!(
            "unknown response 0x{:02x}",
            other
        ))),
    }
}

fn unexpected_sync_byte_message(received: u8) -> String {
    let hint = match received {
        0xFE => {
            "; 0xFE is a MAVLink v1 frame marker, so application firmware may already be running"
        }
        0xFD => {
            "; 0xFD is a MAVLink v2 frame marker, so application firmware may already be running"
        }
        _ => "",
    };
    format!(
        "expected INSYNC (0x{:02x}), got 0x{:02x}{}",
        PROTO_INSYNC, received, hint
    )
}

pub(super) fn send_cmd(
    port: &mut dyn SerialPort,
    cmd: u8,
    wait_ok: bool,
) -> Result<(), BootloaderError> {
    port.write_all(&[cmd, PROTO_EOC])?;
    if wait_ok {
        expect_ok(port)
    } else {
        Ok(())
    }
}

pub(super) fn try_sync(
    port: &mut dyn SerialPort,
    retries: u32,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<(), BootloaderError> {
    port.set_timeout(timeout)?;
    let _ = port.clear(serialport::ClearBuffer::All);

    let mut last_error = None;
    for attempt in 0..retries {
        if cancel.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        match send_cmd(port, PROTO_GET_SYNC, true) {
            Ok(()) => return Ok(()),
            Err(error) => last_error = Some(error.to_string()),
        }

        if attempt + 1 < retries {
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    Err(BootloaderError::Protocol(sync_failure_message(
        retries,
        last_error.as_deref(),
    )))
}

fn sync_failure_message(retries: u32, last_error: Option<&str>) -> String {
    match last_error {
        Some(error) => format!(
            "no PX4 bootloader sync response after {} attempts; last error: {}",
            retries, error
        ),
        None => format!("no PX4 bootloader sync response after {} attempts", retries),
    }
}

pub(super) fn get_device_u32(port: &mut dyn SerialPort, param: u8) -> Result<u32, BootloaderError> {
    port.set_timeout(Duration::from_secs(2))?;
    port.write_all(&[PROTO_GET_DEVICE, param, PROTO_EOC])?;
    let mut buf = [0u8; 4];
    read_exact(port, &mut buf)?;
    expect_ok(port)?;
    Ok(u32::from_le_bytes(buf))
}

#[cfg(test)]
#[path = "../../../test/rust/bootloader/wire.rs"]
mod tests;
