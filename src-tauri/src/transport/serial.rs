use std::io::{self, Read, Write};
use std::time::Duration;

use crate::transport::Transport;

pub struct SerialTransport {
    port: Box<dyn serialport::SerialPort>,
}

impl SerialTransport {
    pub fn open(path: &str, baud_rate: u32) -> Result<Self, String> {
        let port = serialport::new(path, baud_rate)
            .timeout(Duration::from_millis(1))
            .open()
            .map_err(|e| {
                format!(
                    "Failed to open serial port {} at {} baud: {}",
                    path, baud_rate, e
                )
            })?;

        Ok(Self { port })
    }
}

impl Transport for SerialTransport {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.port.read(buf)
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        self.port.write_all(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.port.flush()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn reports_serial_open_failure_with_port_and_baud_rate() {
        let path = "/dev/uav-gcs-port-that-does-not-exist";
        let error = SerialTransport::open(path, 115_200)
            .err()
            .expect("nonexistent serial port should fail");

        assert!(error.contains(path));
        assert!(error.contains("115200"));
    }
}
