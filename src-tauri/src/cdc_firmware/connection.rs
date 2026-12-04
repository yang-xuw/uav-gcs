use super::types::DeviceInfo;
use super::wire::{Client, RETRY_DELAY};
use super::{Error, Result};
use crate::serial_probe::{is_candidate, prioritize_new, ProbeBackoff};
use serialport::{SerialPort, SerialPortInfo, SerialPortType};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

mod tracking;
#[cfg(windows)]
mod windows;
use tracking::{Tracker, UsbPort};

const SCAN_INTERVAL: Duration = Duration::from_millis(50);
const TRACKED_PROBE_TIMEOUT: Duration = Duration::from_millis(350);
const FIXED_PROBE_TIMEOUT: Duration = Duration::from_secs(2);
/// Automatic discovery probes every candidate port, so a port that is not an
/// FWUP device gets a short handshake and backs off further after each failure.
const DISCOVERY_PROBE_TIMEOUT: Duration = Duration::from_millis(350);
const DISCOVERY_BACKOFF_MAX: Duration = Duration::from_secs(2);

#[derive(Clone, Debug)]
pub struct Identity {
    pub port: String,
    usb: Option<(u16, u16, String)>,
    tracked: Option<UsbPort>,
}
impl Identity {
    fn from_port(port: &SerialPortInfo) -> Self {
        let usb = match &port.port_type {
            SerialPortType::UsbPort(usb) => usb
                .serial_number
                .as_ref()
                .filter(|serial| !serial.is_empty())
                .map(|serial| (usb.vid, usb.pid, serial.clone())),
            _ => None,
        };
        Self {
            port: port.port_name.clone(),
            usb,
            tracked: None,
        }
    }

    fn from_tracked(port: UsbPort) -> Self {
        Self {
            port: port.port.clone(),
            usb: None,
            tracked: Some(port),
        }
    }

    fn matches(&self, other: &Self) -> bool {
        match &self.usb {
            Some(usb) => other.usb.as_ref() == Some(usb),
            None => same_port(&self.port, &other.port),
        }
    }
}

pub(super) fn same_port(left: &str, right: &str) -> bool {
    if cfg!(windows) {
        left.eq_ignore_ascii_case(right)
    } else {
        left == right
    }
}

pub struct Selection {
    pub port: Option<String>,
    tracker: Option<Tracker>,
}

impl Selection {
    pub fn capture(port: Option<String>, source_port: Option<&str>) -> Result<Self> {
        let tracker = source_port
            .map(|source| {
                if port.is_some() {
                    return Err(Error::Invalid(
                        "Select either a bootloader port or a running USB serial port.".into(),
                    ));
                }
                Tracker::capture(source, tracking::usb_ports()?)
            })
            .transpose()?;
        Ok(Self { port, tracker })
    }

    pub fn source_port(&self) -> Option<&str> {
        self.tracker.as_ref().map(Tracker::source_port)
    }

    fn scan(&mut self, previous: Option<&Identity>) -> Result<PortScan> {
        let tracked_bootloader = previous.and_then(|identity| identity.tracked.as_ref());
        if self.tracker.is_some() || tracked_bootloader.is_some() {
            let ports = tracking::usb_ports()?;
            let matched = if let Some(bootloader) = tracked_bootloader {
                ports
                    .iter()
                    .filter(|port| bootloader.same_device(port))
                    .cloned()
                    .collect()
            } else {
                self.tracker
                    .as_mut()
                    .expect("tracked discovery")
                    .candidates(&ports)
            };
            return Ok(PortScan {
                candidates: matched.into_iter().map(Identity::from_tracked).collect(),
                probe_all: true,
            });
        }

        let ports = serialport::available_ports()?;
        Ok(PortScan {
            probe_all: self.port.is_none() && previous.is_none(),
            candidates: candidates(ports, self.port.as_deref(), previous),
        })
    }
}

struct PortScan {
    candidates: Vec<Identity>,
    /// Automatic discovery and USB tracking probe every candidate in turn;
    /// GET_INFO identifies the bootloader. A fixed port or a reconnect to a
    /// device without USB identity must match exactly one port.
    probe_all: bool,
}

impl Selection {
    /// Automatic discovery of any FWUP bootloader on any serial port.
    pub fn automatic() -> Self {
        Self {
            port: None,
            tracker: None,
        }
    }

    pub fn is_automatic(&self) -> bool {
        self.port.is_none() && self.tracker.is_none()
    }
}

fn select_candidate(candidates: &[Identity]) -> Result<Option<&Identity>> {
    match candidates {
        [] => Ok(None),
        [identity] => Ok(Some(identity)),
        _ => Err(Error::Invalid(
            "Multiple serial ports match the CDC bootloader. Select the intended serial port."
                .into(),
        )),
    }
}

/// Ports to probe. Automatic discovery returns every candidate serial port.
fn candidates(
    ports: Vec<SerialPortInfo>,
    requested: Option<&str>,
    previous: Option<&Identity>,
) -> Vec<Identity> {
    let matches: Vec<_> = ports
        .iter()
        .filter(|port| {
            if let Some(previous) = previous {
                return previous.matches(&Identity::from_port(port));
            }
            if let Some(requested) = requested {
                return same_port(&port.port_name, requested);
            }
            is_candidate(port)
        })
        .map(Identity::from_port)
        .collect();
    if matches.is_empty() {
        let port = previous
            .filter(|identity| identity.usb.is_none())
            .map(|identity| identity.port.as_str())
            .or_else(|| if previous.is_none() { requested } else { None });
        if let Some(port) = port {
            return vec![Identity {
                port: port.into(),
                usb: None,
                tracked: None,
            }];
        }
    }
    matches
}

pub fn wait(cancel: &AtomicBool, duration: Duration) -> Result<()> {
    let deadline = Instant::now() + duration;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(Error::Cancelled);
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Ok(());
        }
        std::thread::sleep(remaining.min(Duration::from_millis(25)));
    }
}

pub type Connection = (Client<Box<dyn SerialPort>>, DeviceInfo, Identity);

pub fn connect(
    selection: &mut Selection,
    previous: Option<&Identity>,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<Connection> {
    let tracked =
        selection.tracker.is_some() || previous.is_some_and(|device| device.tracked.is_some());
    let deadline = Instant::now() + timeout;
    let mut last_error = None;
    // A port is probed again no sooner than RETRY_DELAY, as the protocol requires.
    let mut fixed_backoff = ProbeBackoff::new(RETRY_DELAY, RETRY_DELAY);
    let mut discovery_backoff = ProbeBackoff::new(RETRY_DELAY, DISCOVERY_BACKOFF_MAX);
    let mut visible = HashSet::new();
    while Instant::now() < deadline {
        if cancel.load(Ordering::SeqCst) {
            return Err(Error::Cancelled);
        }
        let scan = match selection.scan(previous) {
            Ok(scan) => scan,
            Err(error) if error.transport_failure() => {
                last_error = Some(error.to_string());
                wait(cancel, SCAN_INTERVAL)?;
                continue;
            }
            Err(error) => return Err(error),
        };
        let (mut ports, probe_timeout, backoff) = if tracked {
            (scan.candidates, TRACKED_PROBE_TIMEOUT, &mut fixed_backoff)
        } else if scan.probe_all {
            (
                scan.candidates,
                DISCOVERY_PROBE_TIMEOUT,
                &mut discovery_backoff,
            )
        } else {
            let port = select_candidate(&scan.candidates)?.cloned();
            (
                port.into_iter().collect(),
                FIXED_PROBE_TIMEOUT,
                &mut fixed_backoff,
            )
        };
        let now_visible: HashSet<String> = ports.iter().map(|port| port.port.clone()).collect();
        for port in now_visible.symmetric_difference(&visible) {
            backoff.reset(port);
        }
        // A device that was just reset or plugged in is usually the one to update.
        prioritize_new(&mut ports, &visible, |identity| identity.port.as_str());
        visible = now_visible;

        for identity in &ports {
            if cancel.load(Ordering::SeqCst) {
                return Err(Error::Cancelled);
            }
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            if !backoff.should_probe(&identity.port, now) {
                continue;
            }
            let budget = probe_timeout.min(deadline.saturating_duration_since(now));
            match probe(identity, cancel, budget) {
                Ok(connection) => return Ok(connection),
                Err(Error::Cancelled) => return Err(Error::Cancelled),
                // When probing several ports, any failure only means this port is not the bootloader.
                Err(error) if scan.probe_all || error.transport_failure() => {
                    last_error = Some(format!("{}: {error}", identity.port));
                    backoff.record_failure(&identity.port, Instant::now());
                }
                Err(error) => return Err(error),
            }
        }
        wait(cancel, SCAN_INTERVAL)?;
    }
    let mut message = match selection.source_port() {
        Some(source) => format!("Timed out waiting for a CDC bootloader on the USB connection for {source}."),
        None => "Timed out waiting for a CDC bootloader. Reset or reconnect the device after starting the update.".to_owned(),
    };
    if let Some(error) = last_error {
        message.push_str(&format!(" Last error: {error}"));
    }
    Err(Error::Io(std::io::Error::new(
        std::io::ErrorKind::TimedOut,
        message,
    )))
}

fn probe(identity: &Identity, cancel: &AtomicBool, timeout: Duration) -> Result<Connection> {
    if cancel.load(Ordering::SeqCst) {
        return Err(Error::Cancelled);
    }
    let port = serialport::new(&identity.port, 115200)
        .data_bits(serialport::DataBits::Eight)
        .flow_control(serialport::FlowControl::None)
        .parity(serialport::Parity::None)
        .stop_bits(serialport::StopBits::One)
        .dtr_on_open(true)
        .timeout(Duration::from_millis(100))
        .open()?;
    let _ = port.clear(serialport::ClearBuffer::Input);
    let mut client = Client::new(port);
    let info = client.probe_info(timeout, cancel)?;
    if let Some(expected) = &identity.tracked {
        let still_present = tracking::usb_ports()?
            .iter()
            .any(|port| same_port(&identity.port, &port.port) && expected.same_device(port));
        if !still_present {
            return Err(std::io::Error::new(
                std::io::ErrorKind::NotConnected,
                "The USB bootloader port changed during the handshake.",
            )
            .into());
        }
    }
    Ok((client, info, identity.clone()))
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/connection.rs"]
mod tests;
