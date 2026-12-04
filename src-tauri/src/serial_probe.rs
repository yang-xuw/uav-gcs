//! Serial port discovery shared by the PX4 bootloader and CDC firmware tools.
//!
//! Both tools probe every plausible USB serial port, try ports that just
//! appeared first (a device that was reset or plugged in), and back off from
//! ports that keep failing so one silent device cannot delay the others.
use serialport::{SerialPortInfo, SerialPortType};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

pub fn port_label(port: &SerialPortInfo) -> String {
    match &port.port_type {
        SerialPortType::UsbPort(info) => info
            .product
            .as_deref()
            .or(info.manufacturer.as_deref())
            .unwrap_or("USB Serial")
            .to_string(),
        SerialPortType::BluetoothPort => "Bluetooth".to_string(),
        SerialPortType::PciPort => "PCI".to_string(),
        SerialPortType::Unknown => "Unknown".to_string(),
    }
}

/// Whether a firmware tool may probe this port: USB serial devices and common
/// flight-controller device names, excluding Bluetooth links.
pub fn is_candidate(port: &SerialPortInfo) -> bool {
    let usb_id = match &port.port_type {
        SerialPortType::UsbPort(info) => format!("{:04X}:{:04X}", info.vid, info.pid),
        _ => String::new(),
    };
    let description = format!("{} {} {}", port.port_name, port_label(port), usb_id).to_lowercase();
    if description.contains("bluetooth") {
        return false;
    }
    matches!(port.port_type, SerialPortType::UsbPort(_))
        || ["acm", "usbmodem", "px4", "pixhawk", "fmu", "stm"]
            .iter()
            .any(|name| description.contains(name))
}

/// Moves ports that were not visible in the previous scan to the front,
/// keeping the existing order otherwise.
pub fn prioritize_new<T>(
    items: &mut [T],
    previously_visible: &HashSet<String>,
    name: impl Fn(&T) -> &str,
) {
    items.sort_by_key(|item| previously_visible.contains(name(item)));
}

pub struct ProbeBackoff {
    base: Duration,
    max: Duration,
    ports: HashMap<String, (u32, Instant)>,
}

impl ProbeBackoff {
    /// Failed ports wait `base`, doubling per failure up to `max`.
    pub fn new(base: Duration, max: Duration) -> Self {
        Self {
            base,
            max,
            ports: HashMap::new(),
        }
    }

    pub fn should_probe(&self, port: &str, now: Instant) -> bool {
        self.ports
            .get(port)
            .map_or(true, |(_, next_probe_at)| now >= *next_probe_at)
    }

    pub fn record_failure(&mut self, port: &str, now: Instant) {
        let failures = self.ports.get(port).map_or(0, |(failures, _)| *failures);
        let delay = (self.base * (1_u32 << failures.min(4))).min(self.max);
        self.ports
            .insert(port.to_string(), (failures.saturating_add(1), now + delay));
    }

    /// A port that disappears and comes back is a new device and is probed at once.
    pub fn reset(&mut self, port: &str) {
        self.ports.remove(port);
    }
}

#[cfg(test)]
#[path = "../../test/rust/serial_probe.rs"]
mod tests;
