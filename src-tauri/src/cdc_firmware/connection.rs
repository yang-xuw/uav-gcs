use super::types::DeviceInfo;
use super::wire::Client;
use super::{Error, Result};
use serialport::{SerialPort, SerialPortInfo, SerialPortType};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct Identity {
    pub port: String,
    usb: Option<(u16, u16, String)>,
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
        }
    }
    fn matches(&self, other: &Self) -> bool {
        match &self.usb {
            Some(usb) => other.usb.as_ref() == Some(usb),
            None => self.port == other.port,
        }
    }
}

fn candidates(
    ports: Vec<SerialPortInfo>,
    requested: Option<&str>,
    previous: Option<&Identity>,
) -> Result<Vec<Identity>> {
    let matches: Vec<_> = ports.iter().filter(|port| {
        if let Some(previous) = previous { return previous.matches(&Identity::from_port(port)); }
        if let Some(requested) = requested { return port.port_name == requested; }
        matches!(&port.port_type, SerialPortType::UsbPort(usb) if usb.vid == 0xcafe && usb.pid == 0x1004)
    }).map(Identity::from_port).collect();
    if matches.len() > 1 {
        return Err(Error::Invalid(
            "Multiple CDC bootloaders found. Select the intended serial port.".into(),
        ));
    }
    if matches.is_empty() {
        let port = previous
            .filter(|identity| identity.usb.is_none())
            .map(|identity| identity.port.as_str())
            .or_else(|| if previous.is_none() { requested } else { None });
        if let Some(port) = port {
            return Ok(vec![Identity {
                port: port.into(),
                usb: None,
            }]);
        }
    }
    Ok(matches)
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
    requested: Option<&str>,
    previous: Option<&Identity>,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<Connection> {
    let deadline = Instant::now() + timeout;
    let mut last_error = None;
    while Instant::now() < deadline {
        if cancel.load(Ordering::SeqCst) {
            return Err(Error::Cancelled);
        }
        let ports = serialport::available_ports()?;
        for identity in candidates(ports, requested, previous)? {
            let attempt = (|| {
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
                let info = client.get_info(cancel)?;
                Ok::<_, Error>((client, info))
            })();
            match attempt {
                Ok((client, info)) => return Ok((client, info, identity)),
                Err(error) if error.transport_failure() => {
                    last_error = Some(format!("{}: {error}", identity.port))
                }
                Err(error) => return Err(error),
            }
        }
        wait(cancel, Duration::from_millis(150))?;
    }
    Err(Error::Io(std::io::Error::new(std::io::ErrorKind::TimedOut, format!(
        "Timed out waiting for a CDC bootloader. Reset or reconnect the device after starting the update.{}",
        last_error.map(|error| format!(" Last error: {error}")).unwrap_or_default()
    ))))
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/connection.rs"]
mod tests;
