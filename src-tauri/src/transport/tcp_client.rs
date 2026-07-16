use std::io::{self, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use crate::transport::Transport;

pub struct TcpClientTransport {
    stream: TcpStream,
}

impl TcpClientTransport {
    pub fn open(host: &str, port: u16) -> Result<Self, String> {
        let addr = format!("{}:{}", host, port);
        let mut addrs = addr
            .to_socket_addrs()
            .map_err(|e| format!("Failed to resolve {}: {}", addr, e))?;
        let socket_addr = addrs
            .next()
            .ok_or_else(|| format!("No socket address resolved for {}", addr))?;
        let stream = TcpStream::connect_timeout(&socket_addr, Duration::from_secs(2))
            .map_err(|error| match error.kind() {
                io::ErrorKind::ConnectionRefused => format!(
                    "TCP connection to {} was refused. Check that the server is running and the port is correct.",
                    addr
                ),
                io::ErrorKind::TimedOut => format!(
                    "TCP connection to {} timed out after 2 seconds. Check the address, firewall, and network route.",
                    addr
                ),
                _ => format!("Failed to connect to {}: {}", addr, error),
            })?;
        stream
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set nonblocking: {}", e))?;

        Ok(Self { stream })
    }
}

impl Transport for TcpClientTransport {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn connects_only_after_server_accepts_socket() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept_thread = std::thread::spawn(move || listener.accept().unwrap());

        let transport = TcpClientTransport::open("127.0.0.1", port);

        assert!(transport.is_ok());
        let _ = accept_thread.join().unwrap();
    }

    #[test]
    fn reports_unavailable_endpoint_with_address() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let error = TcpClientTransport::open("127.0.0.1", port)
            .err()
            .expect("closed endpoint should reject the connection");

        assert!(error.contains(&format!("127.0.0.1:{}", port)));
    }
}
