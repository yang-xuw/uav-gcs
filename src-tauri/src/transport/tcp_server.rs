use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};

use crate::transport::Transport;

pub struct TcpServerTransport {
    listener: TcpListener,
    stream: Option<TcpStream>,
}

impl TcpServerTransport {
    pub fn open(host: &str, port: u16) -> Result<Self, String> {
        let bind_addr = format!("{}:{}", host, port);
        let listener = TcpListener::bind(&bind_addr)
            .map_err(|e| format!("Failed to bind TCP server to {}: {}", bind_addr, e))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set TCP server nonblocking: {}", e))?;

        Ok(Self {
            listener,
            stream: None,
        })
    }

    fn accept_client(&mut self) -> io::Result<()> {
        if self.stream.is_some() {
            return Ok(());
        }

        match self.listener.accept() {
            Ok((stream, _peer_addr)) => {
                stream.set_nonblocking(true)?;
                stream.set_nodelay(true)?;
                self.stream = Some(stream);
                Ok(())
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(()),
            Err(e) => Err(e),
        }
    }

    fn clear_stream_on_disconnect(&mut self, result: &io::Result<()>) {
        if result.as_ref().is_err_and(|e| is_peer_disconnect(e.kind())) {
            self.stream = None;
        }
    }
}

impl Transport for TcpServerTransport {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.accept_client()?;

        let Some(stream) = self.stream.as_mut() else {
            return Ok(0);
        };

        match stream.read(buf) {
            Ok(0) => {
                self.stream = None;
                Ok(0)
            }
            Ok(n) => Ok(n),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(0),
            Err(e) if is_peer_disconnect(e.kind()) => {
                self.stream = None;
                Ok(0)
            }
            Err(e) => Err(e),
        }
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        let Some(stream) = self.stream.as_mut() else {
            return Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "No TCP client connected",
            ));
        };

        let result = stream.write_all(data);
        self.clear_stream_on_disconnect(&result);
        result
    }

    fn flush(&mut self) -> io::Result<()> {
        let Some(stream) = self.stream.as_mut() else {
            return Ok(());
        };

        let result = stream.flush();
        self.clear_stream_on_disconnect(&result);
        result
    }
}

fn is_peer_disconnect(kind: io::ErrorKind) -> bool {
    matches!(
        kind,
        io::ErrorKind::BrokenPipe
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
            | io::ErrorKind::NotConnected
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn accepts_client_and_exchanges_bytes() {
        let mut transport = TcpServerTransport::open("127.0.0.1", 0).unwrap();
        let addr = transport.listener.local_addr().unwrap();
        let mut client = TcpStream::connect(addr).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        client.write_all(b"abc").unwrap();

        let mut buf = [0u8; 8];
        let deadline = Instant::now() + Duration::from_secs(1);
        let n = loop {
            let n = transport.read(&mut buf).unwrap();
            if n > 0 {
                break n;
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(&buf[..n], b"abc");

        transport.write_all(b"ok").unwrap();
        let mut reply = [0u8; 2];
        client.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"ok");
    }
}
