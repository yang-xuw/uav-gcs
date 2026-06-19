use std::io::{self, Read, Write};
use std::net::TcpStream;

use crate::transport::Transport;

pub struct TcpClientTransport {
    stream: TcpStream,
}

impl TcpClientTransport {
    pub fn open(host: &str, port: u16) -> Result<Self, String> {
        let addr = format!("{}:{}", host, port);
        let stream = TcpStream::connect(&addr)
            .map_err(|e| format!("Failed to connect to {}: {}", addr, e))?;
        stream
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set nonblocking: {}", e))?;

        Ok(Self { stream })
    }
}

impl Transport for TcpClientTransport {
    fn kind(&self) -> &'static str {
        "tcp-client"
    }

    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.stream.read(buf) {
            Ok(0) => Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "TCP peer disconnected",
            )),
            other => other,
        }
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        self.stream.write_all(data)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}
