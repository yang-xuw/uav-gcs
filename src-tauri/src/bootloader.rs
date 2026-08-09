use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::Serialize;
use serialport::SerialPort;
use tauri::{AppHandle, Emitter};

const PROTO_INSYNC: u8 = 0x12;
const PROTO_OK: u8 = 0x10;
const PROTO_FAILED: u8 = 0x11;
const PROTO_INVALID: u8 = 0x13;
const PROTO_BAD_SILICON_REV: u8 = 0x14;
const PROTO_EOC: u8 = 0x20;

const PROTO_GET_SYNC: u8 = 0x21;
const PROTO_GET_DEVICE: u8 = 0x22;
const PROTO_CHIP_ERASE: u8 = 0x23;
const PROTO_PROG_MULTI: u8 = 0x27;
const PROTO_GET_CRC: u8 = 0x29;
const PROTO_BOOT: u8 = 0x30;

const INFO_BL_REV: u8 = 1;
const INFO_BOARD_ID: u8 = 2;
const INFO_BOARD_REV: u8 = 3;
const INFO_FLASH_SIZE: u8 = 4;

const PROG_MULTI_MAX: usize = 64;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlashProgress {
    pub stage: String,
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootloaderFound {
    pub port: String,
    pub bl_rev: u32,
    pub board_id: u32,
    pub board_rev: u32,
    pub flash_size: u32,
}

pub struct BootloaderConnection<P> {
    pub info: BootloaderFound,
    port: P,
}

impl<P> BootloaderConnection<P> {
    pub fn new(info: BootloaderFound, port: P) -> Self {
        Self { info, port }
    }

    pub fn into_port(self) -> P {
        self.port
    }
}

pub type RetainedBootloaderConnection = BootloaderConnection<Box<dyn SerialPort>>;
pub type SharedBootloaderConnection = Arc<Mutex<Option<RetainedBootloaderConnection>>>;

pub fn take_matching_connection<P>(
    slot: &Mutex<Option<BootloaderConnection<P>>>,
    port_name: &str,
) -> Option<BootloaderConnection<P>> {
    let mut connection = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if connection
        .as_ref()
        .is_some_and(|retained| retained.info.port == port_name)
    {
        connection.take()
    } else {
        None
    }
}

pub fn take_retained_connection(
    slot: &SharedBootloaderConnection,
    port_name: Option<&str>,
) -> Option<RetainedBootloaderConnection> {
    match port_name {
        Some(port_name) => take_matching_connection(slot, port_name),
        None => slot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take(),
    }
}

#[derive(Debug)]
pub enum BootloaderError {
    Io(std::io::Error),
    Protocol(String),
    CrcMismatch { local: u32, board: u32 },
    Cancelled,
}

impl std::fmt::Display for BootloaderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BootloaderError::Io(e) => write!(f, "Serial I/O error: {}", e),
            BootloaderError::Protocol(msg) => write!(f, "{}", msg),
            BootloaderError::CrcMismatch { local, board } => {
                write!(
                    f,
                    "CRC mismatch: local=0x{:08X}, board=0x{:08X}",
                    local, board
                )
            }
            BootloaderError::Cancelled => write!(f, "Cancelled by user"),
        }
    }
}

impl From<std::io::Error> for BootloaderError {
    fn from(e: std::io::Error) -> Self {
        BootloaderError::Io(e)
    }
}

impl From<serialport::Error> for BootloaderError {
    fn from(e: serialport::Error) -> Self {
        BootloaderError::Io(e.into())
    }
}

fn emit_progress(app_handle: &AppHandle, stage: &str, percent: f64, message: &str) {
    let _ = app_handle.emit(
        "flash-progress",
        FlashProgress {
            stage: stage.to_string(),
            percent,
            message: message.to_string(),
        },
    );
}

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

fn px4_crc32_update(data: &[u8], state: u32) -> u32 {
    let table = crc32_table();
    let mut c = state;
    for &b in data {
        c = table[((c ^ b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    c
}

fn px4_crc32_fill_ff(count: usize, state: u32) -> u32 {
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

fn open_port(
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

fn read_exact(port: &mut dyn SerialPort, buf: &mut [u8]) -> Result<(), BootloaderError> {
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

fn expect_ok(port: &mut dyn SerialPort) -> Result<(), BootloaderError> {
    let mut resp = [0u8; 2];
    read_exact(port, &mut resp)?;

    if resp[0] != PROTO_INSYNC {
        return Err(BootloaderError::Protocol(format!(
            "expected INSYNC (0x{:02x}), got 0x{:02x}",
            PROTO_INSYNC, resp[0]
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

fn send_cmd(port: &mut dyn SerialPort, cmd: u8, wait_ok: bool) -> Result<(), BootloaderError> {
    port.write_all(&[cmd, PROTO_EOC])?;
    if wait_ok {
        expect_ok(port)
    } else {
        Ok(())
    }
}

fn try_sync(
    port: &mut dyn SerialPort,
    retries: u32,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<(), BootloaderError> {
    port.set_timeout(timeout)?;
    let _ = port.clear(serialport::ClearBuffer::All);

    for attempt in 0..retries {
        if cancel.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        if send_cmd(port, PROTO_GET_SYNC, true).is_ok() {
            return Ok(());
        }

        if attempt + 1 < retries {
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    Err(BootloaderError::Protocol(
        "no PX4 bootloader sync response".into(),
    ))
}

fn get_device_u32(port: &mut dyn SerialPort, param: u8) -> Result<u32, BootloaderError> {
    port.set_timeout(Duration::from_secs(2))?;
    port.write_all(&[PROTO_GET_DEVICE, param, PROTO_EOC])?;
    let mut buf = [0u8; 4];
    read_exact(port, &mut buf)?;
    expect_ok(port)?;
    Ok(u32::from_le_bytes(buf))
}

// --- Port detection ---

pub fn find_candidate_ports() -> Vec<String> {
    let ports = match serialport::available_ports() {
        Ok(p) => p,
        Err(_) => return vec![],
    };

    ports
        .into_iter()
        .filter_map(|p| {
            let desc = format!(
                "{} {} {:?}",
                p.port_name,
                serial_port_label(&p),
                match &p.port_type {
                    serialport::SerialPortType::UsbPort(i) => {
                        format!("{:04X}:{:04X}", i.vid, i.pid)
                    }
                    _ => String::new(),
                }
            )
            .to_lowercase();

            if desc.contains("bluetooth") {
                return None;
            }

            let is_candidate = matches!(p.port_type, serialport::SerialPortType::UsbPort(_))
                || desc.contains("acm")
                || desc.contains("usbmodem")
                || desc.contains("px4")
                || desc.contains("pixhawk")
                || desc.contains("fmu")
                || desc.contains("stm");

            is_candidate.then_some(p.port_name)
        })
        .collect()
}

fn serial_port_label(port: &serialport::SerialPortInfo) -> String {
    match &port.port_type {
        serialport::SerialPortType::UsbPort(info) => info
            .product
            .as_deref()
            .or(info.manufacturer.as_deref())
            .unwrap_or("USB Serial")
            .to_string(),
        serialport::SerialPortType::BluetoothPort => "Bluetooth".to_string(),
        serialport::SerialPortType::PciPort => "PCI".to_string(),
        serialport::SerialPortType::Unknown => "Unknown".to_string(),
    }
}

// --- Background detection (matches Python wait_for_bootloader) ---

pub fn run_detection_loop(
    app_handle: AppHandle,
    cancel_flag: Arc<AtomicBool>,
    port_override: Option<String>,
    retained_connection: SharedBootloaderConnection,
) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let result = detection_loop(
            &app_handle,
            &cancel_flag,
            port_override,
            &retained_connection,
        );
        if let Err(e) = result {
            let msg = match e {
                BootloaderError::Cancelled => "Detection cancelled".into(),
                _ => format!("{}", e),
            };
            let _ = app_handle.emit("log-msg", format!("Bootloader detection: {}", msg));
        }
    })
}

fn detection_loop(
    app_handle: &AppHandle,
    cancel: &AtomicBool,
    port_override: Option<String>,
    retained_connection: &SharedBootloaderConnection,
) -> Result<(), BootloaderError> {
    if let Some(port) = port_override {
        let mut ser = open_port(&port, 115200, Duration::from_millis(250))?;
        try_sync(ser.as_mut(), 8, Duration::from_millis(250), cancel)?;
        let mut info = read_device_info(ser.as_mut())?;
        info.port = port;
        retain_and_emit(app_handle, retained_connection, info, ser);
        return Ok(());
    }

    let mut printed: Vec<String> = Vec::new();

    while !cancel.load(Ordering::SeqCst) {
        let ports = find_candidate_ports();

        for p in &ports {
            if cancel.load(Ordering::SeqCst) {
                return Err(BootloaderError::Cancelled);
            }

            if !printed.contains(p) {
                printed.push(p.clone());
                let _ = app_handle.emit("log-msg", format!("Bootloader scan: found port {}", p));
            }

            let mut ser = match open_port(p, 115200, Duration::from_millis(250)) {
                Ok(s) => s,
                Err(_) => continue,
            };

            match try_sync(ser.as_mut(), 4, Duration::from_millis(250), cancel) {
                Ok(()) => {
                    let mut info = match read_device_info(ser.as_mut()) {
                        Ok(info) => info,
                        Err(e) => {
                            let _ = app_handle
                                .emit("log-msg", format!("Sync ok but failed to read info: {}", e));
                            continue;
                        }
                    };
                    info.port = p.clone();
                    retain_and_emit(app_handle, retained_connection, info, ser);
                    return Ok(());
                }
                Err(BootloaderError::Cancelled) => return Err(BootloaderError::Cancelled),
                Err(_) => {}
            }
        }

        std::thread::sleep(Duration::from_millis(50));
    }

    Err(BootloaderError::Cancelled)
}

fn retain_and_emit(
    app_handle: &AppHandle,
    retained_connection: &SharedBootloaderConnection,
    info: BootloaderFound,
    port: Box<dyn SerialPort>,
) {
    *retained_connection
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) =
        Some(BootloaderConnection::new(info.clone(), port));
    let _ = app_handle.emit("bootloader-found", info);
}

fn read_device_info(port: &mut dyn SerialPort) -> Result<BootloaderFound, BootloaderError> {
    port.set_timeout(Duration::from_secs(2))?;
    let bl_rev = get_device_u32(port, INFO_BL_REV)?;
    let board_id = get_device_u32(port, INFO_BOARD_ID)?;
    let board_rev = get_device_u32(port, INFO_BOARD_REV)?;
    let flash_size = get_device_u32(port, INFO_FLASH_SIZE)?;
    Ok(BootloaderFound {
        port: String::new(),
        bl_rev,
        board_id,
        board_rev,
        flash_size,
    })
}

// --- Main flash entry ---

#[derive(Default)]
pub struct FlashFlags {
    pub expected_board_id: Option<u32>,
}

pub struct FlashOutcome {
    pub bytes_written: usize,
}

pub fn flash_firmware(
    port_name: Option<&str>,
    firmware_path: &Path,
    app_handle: &AppHandle,
    cancel_flag: &AtomicBool,
    flags: FlashFlags,
    retained_connection: Option<RetainedBootloaderConnection>,
) -> Result<FlashOutcome, BootloaderError> {
    emit_progress(
        app_handle,
        "waiting",
        0.0,
        "Waiting for a PX4 bootloader...",
    );

    let (detected_port_name, mut port) = acquire_bootloader_port(
        port_name,
        retained_connection,
        app_handle,
        cancel_flag,
        Duration::from_secs(60),
    )?;

    emit_progress(app_handle, "reading-info", 5.0, "Reading device info...");
    port.set_timeout(Duration::from_secs(2))?;

    let bl_rev = get_device_u32(port.as_mut(), INFO_BL_REV)?;
    let board_id = get_device_u32(port.as_mut(), INFO_BOARD_ID)?;
    let board_rev = get_device_u32(port.as_mut(), INFO_BOARD_REV)?;
    let flash_size = get_device_u32(port.as_mut(), INFO_FLASH_SIZE)? as usize;

    let info = BootloaderFound {
        port: detected_port_name,
        bl_rev,
        board_id,
        board_rev,
        flash_size: flash_size as u32,
    };
    let _ = app_handle.emit("bootloader-found", info);

    emit_progress(
        app_handle,
        "reading-info",
        5.0,
        &format!(
            "BL rev={}, Board ID={}, Board rev={}, Flash={} bytes",
            bl_rev, board_id, board_rev, flash_size
        ),
    );

    if let Some(expected) = flags.expected_board_id {
        if board_id != expected {
            return Err(BootloaderError::Protocol(format!(
                "board ID mismatch: expected {}, got {}",
                expected, board_id
            )));
        }
    }

    let mut fw = std::fs::read(firmware_path)
        .map_err(|e| BootloaderError::Protocol(format!("cannot read firmware file: {}", e)))?;

    if fw.is_empty() {
        return Err(BootloaderError::Protocol("firmware file is empty".into()));
    }

    let original_size = fw.len();

    if fw.len() % 4 != 0 {
        let pad = 4 - (fw.len() % 4);
        fw.extend(std::iter::repeat(0xFF).take(pad));
    }

    if fw.len() > flash_size {
        return Err(BootloaderError::Protocol(format!(
            "firmware too large: {} bytes > flash size {} bytes",
            fw.len(),
            flash_size
        )));
    }

    // Erase
    let erase_timeout = 20.0
        + if flash_size > 2_000_000 {
            (flash_size as f64 - 2_000_000.0) / 1_000_000.0 * 4.0
        } else {
            0.0
        };

    emit_progress(
        app_handle,
        "erasing",
        10.0,
        &format!("Erasing flash (may take {}s)...", erase_timeout as u32),
    );

    port.set_timeout(Duration::from_secs_f64(erase_timeout))?;
    send_cmd(port.as_mut(), PROTO_CHIP_ERASE, true)?;
    port.set_timeout(Duration::from_secs(2))?;

    // Program
    emit_progress(app_handle, "programming", 10.0, "Programming...");

    let mut crc: u32 = 0;
    let mut last_percent: u32 = 10;
    let start = Instant::now();

    for off in (0..fw.len()).step_by(PROG_MULTI_MAX) {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        let end = (off + PROG_MULTI_MAX).min(fw.len());
        let chunk = &fw[off..end];

        let mut packet = Vec::with_capacity(3 + chunk.len());
        packet.push(PROTO_PROG_MULTI);
        packet.push(chunk.len() as u8);
        packet.extend_from_slice(chunk);
        packet.push(PROTO_EOC);

        port.write_all(&packet)?;
        expect_ok(port.as_mut())?;

        crc = px4_crc32_update(chunk, crc);

        let percent = 10 + ((off + chunk.len()) as f64 / fw.len() as f64 * 80.0) as u32;
        if percent != last_percent && (percent % 10 == 0 || percent >= 90) {
            let elapsed = start.elapsed().as_secs_f64();
            let speed = if elapsed > 0.0 {
                (off + chunk.len()) as f64 / elapsed / 1024.0
            } else {
                0.0
            };
            emit_progress(
                app_handle,
                "programming",
                percent as f64,
                &format!("{}%  {:.1} KiB/s", percent, speed),
            );
            last_percent = percent;
        }
    }

    if flash_size > fw.len() {
        crc = px4_crc32_fill_ff(flash_size - fw.len(), crc);
    }

    // Verify CRC
    emit_progress(app_handle, "verifying", 95.0, "Verifying CRC...");

    port.set_timeout(Duration::from_secs(5))?;
    port.write_all(&[PROTO_GET_CRC, PROTO_EOC])?;
    let mut crc_buf = [0u8; 4];
    read_exact(port.as_mut(), &mut crc_buf)?;
    expect_ok(port.as_mut())?;
    let board_crc = u32::from_le_bytes(crc_buf);

    if board_crc != crc {
        return Err(BootloaderError::CrcMismatch {
            local: crc,
            board: board_crc,
        });
    }

    emit_progress(
        app_handle,
        "verifying",
        98.0,
        &format!("CRC OK: 0x{:08X}", crc),
    );

    // Boot
    emit_progress(app_handle, "booting", 100.0, "Booting application...");

    port.write_all(&[PROTO_BOOT, PROTO_EOC])?;
    let _ = port.flush();
    std::thread::sleep(Duration::from_secs(1));

    Ok(FlashOutcome {
        bytes_written: original_size,
    })
}

fn acquire_bootloader_port(
    port_hint: Option<&str>,
    retained_connection: Option<RetainedBootloaderConnection>,
    app_handle: &AppHandle,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<(String, Box<dyn SerialPort>), BootloaderError> {
    if let Some(connection) = retained_connection {
        let port_name = connection.info.port.clone();
        let mut port = connection.into_port();
        emit_progress(
            app_handle,
            "syncing",
            1.0,
            &format!("Using detected bootloader on {}", port_name),
        );
        if try_sync(port.as_mut(), 4, Duration::from_millis(250), cancel).is_ok() {
            return Ok((port_name, port));
        }
    }

    let started = Instant::now();
    while started.elapsed() < timeout {
        if cancel.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        let mut candidates = Vec::new();
        if let Some(port_hint) = port_hint {
            candidates.push(port_hint.to_string());
        }
        for port in find_candidate_ports() {
            if !candidates.contains(&port) {
                candidates.push(port);
            }
        }

        for port_name in candidates {
            if cancel.load(Ordering::SeqCst) {
                return Err(BootloaderError::Cancelled);
            }

            let mut port = match open_port(&port_name, 115200, Duration::from_millis(250)) {
                Ok(port) => port,
                Err(_) => continue,
            };
            if try_sync(port.as_mut(), 4, Duration::from_millis(250), cancel).is_ok() {
                emit_progress(
                    app_handle,
                    "syncing",
                    2.0,
                    &format!("Bootloader synchronized on {}", port_name),
                );
                return Ok((port_name, port));
            }
        }

        std::thread::sleep(Duration::from_millis(100));
    }

    Err(BootloaderError::Protocol(
        "timed out waiting for a PX4 bootloader; reconnect the flight controller in bootloader mode"
            .into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct DropProbe(Arc<AtomicBool>);

    impl Drop for DropProbe {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    fn device(port: &str) -> BootloaderFound {
        BootloaderFound {
            port: port.to_string(),
            bl_rev: 5,
            board_id: 9,
            board_rev: 1,
            flash_size: 2 * 1024 * 1024,
        }
    }

    #[test]
    fn detected_port_is_retained_until_matching_flash_handoff() {
        let dropped = Arc::new(AtomicBool::new(false));
        let slot = Mutex::new(Some(BootloaderConnection::new(
            device("COM7"),
            DropProbe(dropped.clone()),
        )));

        let connection =
            take_matching_connection(&slot, "COM7").expect("matching retained connection");

        assert!(slot.lock().unwrap().is_none());
        assert!(!dropped.load(Ordering::SeqCst));
        drop(connection);
        assert!(dropped.load(Ordering::SeqCst));
    }

    #[test]
    fn different_port_does_not_steal_retained_connection() {
        let dropped = Arc::new(AtomicBool::new(false));
        let slot = Mutex::new(Some(BootloaderConnection::new(
            device("COM7"),
            DropProbe(dropped.clone()),
        )));

        assert!(take_matching_connection(&slot, "COM8").is_none());
        assert!(slot.lock().unwrap().is_some());
        assert!(!dropped.load(Ordering::SeqCst));
    }
}
