use std::io;
use std::net::{SocketAddr, UdpSocket as StdUdpSocket};

use crate::transport::Transport;

pub struct UdpTransport {
    socket: StdUdpSocket,
    remote_addr: Option<SocketAddr>,
}

impl UdpTransport {
    pub fn open(
        local_host: &str,
        local_port: u16,
        remote_host: Option<&str>,
        remote_port: Option<u16>,
    ) -> Result<Self, String> {
        let bind_addr = format!("{}:{}", local_host, local_port);
        let socket = StdUdpSocket::bind(&bind_addr)
            .map_err(|e| format!("Failed to bind UDP socket to {}: {}", bind_addr, e))?;
        socket
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set nonblocking on UDP socket: {}", e))?;

        let remote_addr = match (remote_host, remote_port) {
            (Some(host), Some(port)) => {
                let addr: SocketAddr = format!("{}:{}", host, port)
                    .parse()
                    .map_err(|e| format!("Invalid remote address {}:{}: {}", host, port, e))?;
                Some(addr)
            }
            _ => None,
        };

        Ok(Self { socket, remote_addr })
    }
}

impl Transport for UdpTransport {
    fn kind(&self) -> &'static str {
        "udp"
    }

    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.socket.recv_from(buf) {
            Ok((len, _src)) => Ok(len),
            Err(e) => {
                if e.kind() == io::ErrorKind::WouldBlock {
                    Ok(0)
                } else {
                    Err(e)
                }
            }
        }
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        match self.remote_addr {
            Some(addr) => {
                let sent = self.socket.send_to(data, addr)?;
                if sent != data.len() {
                    return Err(io::Error::new(
                        io::ErrorKind::WriteZero,
                        "Failed to send complete datagram",
                    ));
                }
                Ok(())
            }
            None => Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "No remote peer configured for UDP send",
            )),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
