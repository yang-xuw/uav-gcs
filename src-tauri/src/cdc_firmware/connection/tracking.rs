use super::{Error, Result};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct UsbPort {
    pub port: String,
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub locations: Vec<String>,
}

impl UsbPort {
    fn same_usb_connection(&self, other: &Self) -> bool {
        if !self.locations.is_empty() && !other.locations.is_empty() {
            return self
                .locations
                .iter()
                .any(|location| other.locations.contains(location));
        }
        self.serial
            .as_ref()
            .is_some_and(|serial| other.serial.as_ref() == Some(serial))
    }

    /// Whether `other` is this confirmed bootloader after re-enumeration: the
    /// same USB product on the same connection, with no conflicting serial.
    pub fn same_device(&self, other: &Self) -> bool {
        (self.vid, self.pid) == (other.vid, other.pid)
            && self.same_usb_connection(other)
            && self
                .serial
                .as_ref()
                .zip(other.serial.as_ref())
                .is_none_or(|(left, right)| left == right)
    }

    fn same_visible_port(&self, other: &Self) -> bool {
        super::same_port(&self.port, &other.port) && (self.vid, self.pid) == (other.vid, other.pid)
    }
}

/// Follows a running USB device through its reset. The bootloader is not
/// recognised by any fixed USB ID: it is a port that newly appears on the same
/// USB connection after the source port disappears, confirmed by GET_INFO.
pub(super) struct Tracker {
    source: UsbPort,
    existing_ports: Vec<UsbPort>,
}

impl Tracker {
    pub fn capture(port: &str, ports: Vec<UsbPort>) -> Result<Self> {
        let mut matches = ports
            .iter()
            .filter(|candidate| super::same_port(&candidate.port, port));
        let source = matches.next().cloned().ok_or_else(|| Error::Invalid(format!(
            "USB serial port {port} is unavailable. Start tracking while the device is still running."
        )))?;
        if matches.next().is_some() || source.locations.is_empty() && source.serial.is_none() {
            return Err(Error::Invalid(format!(
                "Cannot establish a USB identity for {port}. Select a bootloader port directly."
            )));
        }
        let existing_ports = ports
            .into_iter()
            .filter(|candidate| *candidate != source)
            .collect();
        Ok(Self {
            source,
            existing_ports,
        })
    }

    pub fn source_port(&self) -> &str {
        &self.source.port
    }

    pub fn candidates(&mut self, ports: &[UsbPort]) -> Vec<UsbPort> {
        // A port that was present before this task cannot establish the
        // transition. Release this exclusion only after it disappears.
        self.existing_ports
            .retain(|known| ports.iter().any(|port| known.same_visible_port(port)));
        if ports.iter().any(|port| self.source.same_visible_port(port)) {
            return Vec::new();
        }
        ports
            .iter()
            .filter(|candidate| {
                self.source.same_usb_connection(candidate)
                    && !self
                        .existing_ports
                        .iter()
                        .any(|known| known.same_visible_port(candidate))
            })
            .cloned()
            .collect()
    }
}

#[cfg(windows)]
pub(super) use super::windows::usb_ports;

#[cfg(not(windows))]
pub(super) fn usb_ports() -> Result<Vec<UsbPort>> {
    use serialport::SerialPortType;

    Ok(serialport::available_ports()?
        .into_iter()
        .filter_map(|port| {
            let SerialPortType::UsbPort(usb) = port.port_type else {
                return None;
            };
            Some(UsbPort {
                port: port.port_name,
                vid: usb.vid,
                pid: usb.pid,
                serial: usb.serial_number.filter(|serial| !serial.trim().is_empty()),
                locations: Vec::new(),
            })
        })
        .collect())
}
