//! Port discovery, probe backoff, and retained bootloader handoff.
use super::wire::{
    get_device_u32, open_port, try_sync, INFO_BL_REV, INFO_BOARD_ID, INFO_BOARD_REV,
    INFO_FLASH_SIZE,
};
use super::{
    emit_log, emit_progress, BootloaderConnection, BootloaderError, BootloaderFound,
    RetainedBootloaderConnection, SharedBootloaderConnection,
};
use serialport::SerialPort;
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const QUICK_SYNC_TIMEOUT: Duration = Duration::from_millis(100);
const HOTPLUG_SCAN_INTERVAL: Duration = Duration::from_millis(20);
const PROBE_BACKOFF_BASE: Duration = Duration::from_millis(250);
const PROBE_BACKOFF_MAX: Duration = Duration::from_secs(2);

#[derive(Default)]
struct ProbeBackoff {
    ports: HashMap<String, ProbeBackoffState>,
}

struct ProbeBackoffState {
    failures: u32,
    next_probe_at: Instant,
}

impl ProbeBackoff {
    fn should_probe(&self, port_name: &str, now: Instant) -> bool {
        match self.ports.get(port_name) {
            Some(state) => now >= state.next_probe_at,
            None => true,
        }
    }

    fn record_failure(&mut self, port_name: &str, now: Instant) {
        let failures = self.ports.get(port_name).map_or(0, |state| state.failures);
        let multiplier = 1_u32 << failures.min(3);
        let delay = (PROBE_BACKOFF_BASE * multiplier).min(PROBE_BACKOFF_MAX);
        self.ports.insert(
            port_name.to_string(),
            ProbeBackoffState {
                failures: failures.saturating_add(1),
                next_probe_at: now + delay,
            },
        );
    }

    fn reset(&mut self, port_name: &str) {
        self.ports.remove(port_name);
    }
}

fn prioritize_new_ports(ports: &mut [String], previously_visible: &HashSet<String>) {
    ports.sort_by_key(|port| previously_visible.contains(port));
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

fn serial_port_diagnostic_label(port_name: &str) -> String {
    let Ok(ports) = serialport::available_ports() else {
        return port_name.to_string();
    };
    let Some(port) = ports.into_iter().find(|port| port.port_name == port_name) else {
        return port_name.to_string();
    };

    match &port.port_type {
        serialport::SerialPortType::UsbPort(info) => {
            let product = info
                .product
                .as_deref()
                .or(info.manufacturer.as_deref())
                .unwrap_or("USB Serial");
            let serial = info
                .serial_number
                .as_deref()
                .map(|value| format!(", serial={}", value))
                .unwrap_or_default();
            format!(
                "{} ({}, VID:PID={:04X}:{:04X}{})",
                port_name, product, info.vid, info.pid, serial
            )
        }
        _ => format!("{} ({})", port_name, serial_port_label(&port)),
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
        emit_log(
            &app_handle,
            "info",
            "scan",
            "Starting fast bootloader scan at 115200 baud, 8N1, 100 ms probes with adaptive backoff",
        );
        let result = detection_loop(
            &app_handle,
            &cancel_flag,
            port_override,
            &retained_connection,
        );
        if let Err(e) = result {
            let (level, msg) = match e {
                BootloaderError::Cancelled => ("debug", "Detection cancelled".into()),
                _ => ("error", format!("{}", e)),
            };
            emit_log(&app_handle, level, "scan", &msg);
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
        emit_log(
            app_handle,
            "info",
            "scan",
            &format!("Opening requested port {}", port),
        );
        let mut ser = open_port(&port, 115200, Duration::from_millis(250)).map_err(|error| {
            BootloaderError::Protocol(format!("failed to open {}: {}", port, error))
        })?;
        try_sync(ser.as_mut(), 8, Duration::from_millis(250), cancel).map_err(|error| {
            BootloaderError::Protocol(format!("failed to synchronize {}: {}", port, error))
        })?;
        let mut info = read_device_info(ser.as_mut()).map_err(|error| {
            BootloaderError::Protocol(format!(
                "failed to read device info from {}: {}",
                port, error
            ))
        })?;
        info.port = port;
        retain_and_emit(app_handle, retained_connection, info, ser);
        return Ok(());
    }

    let mut previously_visible = HashSet::new();
    let mut probe_backoff = ProbeBackoff::default();
    let mut reported_open_errors = HashSet::new();
    let mut reported_sync_errors = HashSet::new();
    let mut scan_passes = 0_u64;
    let mut last_wait_report = Instant::now();
    let mut reported_no_candidates = false;

    while !cancel.load(Ordering::SeqCst) {
        let mut ports = find_candidate_ports();
        prioritize_new_ports(&mut ports, &previously_visible);
        let currently_visible: HashSet<String> = ports.iter().cloned().collect();
        scan_passes += 1;

        if ports.is_empty() && !reported_no_candidates {
            emit_log(
                app_handle,
                "debug",
                "scan",
                "No USB serial candidates are currently visible; waiting for device enumeration",
            );
            reported_no_candidates = true;
        } else if !ports.is_empty() {
            reported_no_candidates = false;
        }

        for p in &ports {
            if cancel.load(Ordering::SeqCst) {
                return Err(BootloaderError::Cancelled);
            }

            let newly_visible = !previously_visible.contains(p);
            if newly_visible {
                probe_backoff.reset(p);
                emit_log(
                    app_handle,
                    "info",
                    "scan",
                    &format!(
                        "Candidate port discovered: {}",
                        serial_port_diagnostic_label(p)
                    ),
                );
            }

            if !probe_backoff.should_probe(p, Instant::now()) {
                continue;
            }

            let mut ser = match open_port(p, 115200, QUICK_SYNC_TIMEOUT) {
                Ok(s) => s,
                Err(error) => {
                    probe_backoff.record_failure(p, Instant::now());
                    let message = format!("Cannot open {}: {}", p, error);
                    if reported_open_errors.insert(message.clone()) {
                        emit_log(app_handle, "warn", "open", &message);
                    }
                    continue;
                }
            };

            let sync_attempts = if newly_visible { 2 } else { 1 };
            match try_sync(ser.as_mut(), sync_attempts, QUICK_SYNC_TIMEOUT, cancel) {
                Ok(()) => {
                    probe_backoff.reset(p);
                    emit_log(
                        app_handle,
                        "info",
                        "sync",
                        &format!("PX4 bootloader sync accepted on {}", p),
                    );
                    let mut info = match read_device_info(ser.as_mut()) {
                        Ok(info) => info,
                        Err(e) => {
                            probe_backoff.record_failure(p, Instant::now());
                            emit_log(
                                app_handle,
                                "error",
                                "device-info",
                                &format!("{} synchronized but device info failed: {}", p, e),
                            );
                            continue;
                        }
                    };
                    info.port = p.clone();
                    retain_and_emit(app_handle, retained_connection, info, ser);
                    return Ok(());
                }
                Err(BootloaderError::Cancelled) => return Err(BootloaderError::Cancelled),
                Err(error) => {
                    probe_backoff.record_failure(p, Instant::now());
                    let message = format!("{} did not answer as a PX4 bootloader: {}", p, error);
                    if reported_sync_errors.insert(message.clone()) {
                        emit_log(app_handle, "debug", "sync", &message);
                    }
                }
            }
        }

        for disappeared in previously_visible.difference(&currently_visible) {
            probe_backoff.reset(disappeared);
            emit_log(
                app_handle,
                "debug",
                "scan",
                &format!("Candidate port disappeared: {}", disappeared),
            );
        }
        previously_visible = currently_visible;

        if last_wait_report.elapsed() >= Duration::from_secs(5) {
            emit_log(
                app_handle,
                "debug",
                "scan",
                &format!(
                    "Still waiting: {} scan passes completed, {} candidate port(s) visible",
                    scan_passes,
                    ports.len()
                ),
            );
            last_wait_report = Instant::now();
        }

        std::thread::sleep(HOTPLUG_SCAN_INTERVAL);
    }

    Err(BootloaderError::Cancelled)
}

fn retain_and_emit(
    app_handle: &AppHandle,
    retained_connection: &SharedBootloaderConnection,
    info: BootloaderFound,
    port: Box<dyn SerialPort>,
) {
    emit_log(
        app_handle,
        "info",
        "device-info",
        &format!(
            "Bootloader ready on {}: protocol rev {}, board ID {}, board rev {}, flash {} bytes",
            info.port, info.bl_rev, info.board_id, info.board_rev, info.flash_size
        ),
    );
    *retained_connection
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) =
        Some(BootloaderConnection::new(info.clone(), port));
    let _ = app_handle.emit("bootloader-found", info);
}

pub(super) fn read_device_info(
    port: &mut dyn SerialPort,
) -> Result<BootloaderFound, BootloaderError> {
    port.set_timeout(Duration::from_secs(2))?;
    let bl_rev = get_device_field(port, INFO_BL_REV, "bootloader revision")?;
    let board_id = get_device_field(port, INFO_BOARD_ID, "board ID")?;
    let board_rev = get_device_field(port, INFO_BOARD_REV, "board revision")?;
    let flash_size = get_device_field(port, INFO_FLASH_SIZE, "flash size")?;
    Ok(BootloaderFound {
        port: String::new(),
        bl_rev,
        board_id,
        board_rev,
        flash_size,
    })
}

fn get_device_field(
    port: &mut dyn SerialPort,
    param: u8,
    field_name: &str,
) -> Result<u32, BootloaderError> {
    get_device_u32(port, param).map_err(|error| {
        BootloaderError::Protocol(format!(
            "GET_DEVICE {} (parameter {}) failed: {}",
            field_name, param, error
        ))
    })
}

pub(super) fn acquire_bootloader_port(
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
        match try_sync(port.as_mut(), 2, QUICK_SYNC_TIMEOUT, cancel) {
            Ok(()) => {
                emit_log(
                    app_handle,
                    "info",
                    "sync",
                    &format!("Retained bootloader session on {} is responsive", port_name),
                );
                return Ok((port_name, port));
            }
            Err(BootloaderError::Cancelled) => return Err(BootloaderError::Cancelled),
            Err(error) => emit_log(
                app_handle,
                "warn",
                "sync",
                &format!(
                    "Retained session on {} is no longer responsive: {}; falling back to scanning",
                    port_name, error
                ),
            ),
        }
    } else {
        emit_log(
            app_handle,
            "debug",
            "open",
            "No retained detection session is available; scanning for a bootloader",
        );
    }

    let started = Instant::now();
    let mut attempts = 0_u64;
    let mut last_wait_report = Instant::now();
    let mut reported_open_errors = HashSet::new();
    let mut reported_sync_errors = HashSet::new();
    let mut previously_visible = HashSet::new();
    let mut probe_backoff = ProbeBackoff::default();
    while started.elapsed() < timeout {
        if cancel.load(Ordering::SeqCst) {
            return Err(BootloaderError::Cancelled);
        }

        let mut candidates = find_candidate_ports();
        prioritize_new_ports(&mut candidates, &previously_visible);
        let currently_visible: HashSet<String> = candidates.iter().cloned().collect();
        if let Some(port_hint) = port_hint {
            if let Some(index) = candidates.iter().position(|port| port == port_hint) {
                let preferred = candidates.remove(index);
                candidates.insert(0, preferred);
            } else {
                candidates.push(port_hint.to_string());
            }
        }

        for port_name in candidates {
            if cancel.load(Ordering::SeqCst) {
                return Err(BootloaderError::Cancelled);
            }

            let newly_visible =
                currently_visible.contains(&port_name) && !previously_visible.contains(&port_name);
            if newly_visible {
                probe_backoff.reset(&port_name);
                emit_log(
                    app_handle,
                    "info",
                    "scan",
                    &format!(
                        "Flash task saw newly enumerated port: {}",
                        serial_port_diagnostic_label(&port_name)
                    ),
                );
            }
            if !probe_backoff.should_probe(&port_name, Instant::now()) {
                continue;
            }

            attempts += 1;
            let mut port = match open_port(&port_name, 115200, QUICK_SYNC_TIMEOUT) {
                Ok(port) => port,
                Err(error) => {
                    probe_backoff.record_failure(&port_name, Instant::now());
                    let message = format!("Cannot open {}: {}", port_name, error);
                    if reported_open_errors.insert(message.clone()) {
                        emit_log(app_handle, "warn", "open", &message);
                    }
                    continue;
                }
            };
            let sync_attempts = if newly_visible { 2 } else { 1 };
            match try_sync(port.as_mut(), sync_attempts, QUICK_SYNC_TIMEOUT, cancel) {
                Ok(()) => {
                    probe_backoff.reset(&port_name);
                    emit_progress(
                        app_handle,
                        "syncing",
                        2.0,
                        &format!("Bootloader synchronized on {}", port_name),
                    );
                    return Ok((port_name, port));
                }
                Err(BootloaderError::Cancelled) => return Err(BootloaderError::Cancelled),
                Err(error) => {
                    probe_backoff.record_failure(&port_name, Instant::now());
                    let message = format!("{} sync failed: {}", port_name, error);
                    if reported_sync_errors.insert(message.clone()) {
                        emit_log(app_handle, "debug", "sync", &message);
                    }
                }
            }
        }

        for disappeared in previously_visible.difference(&currently_visible) {
            probe_backoff.reset(disappeared);
        }
        previously_visible = currently_visible;

        if last_wait_report.elapsed() >= Duration::from_secs(5) {
            emit_log(
                app_handle,
                "debug",
                "scan",
                &format!(
                    "Flash task still waiting after {:.1}s; {} port open/sync attempt(s) completed",
                    started.elapsed().as_secs_f64(),
                    attempts
                ),
            );
            last_wait_report = Instant::now();
        }

        std::thread::sleep(HOTPLUG_SCAN_INTERVAL);
    }

    Err(BootloaderError::Protocol(format!(
        "timed out after {:.1}s and {} port attempt(s) waiting for a PX4 bootloader; reconnect the flight controller in bootloader mode",
        started.elapsed().as_secs_f64(),
        attempts
    )))
}

#[cfg(test)]
#[path = "../../../test/rust/bootloader/detection.rs"]
mod tests;
