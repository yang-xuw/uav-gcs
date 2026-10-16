use std::io;
use std::net::{SocketAddr, UdpSocket as StdUdpSocket};

use crate::transport::{Transport, TransportPeer, TransportReadEvent, TransportWriteTarget};

#[derive(Debug, Clone)]
struct UdpPeer {
    addr: SocketAddr,
    info: TransportPeer,
}

pub struct UdpTransport {
    socket: StdUdpSocket,
    remote_addr: Option<SocketAddr>,
    peers: Vec<UdpPeer>,
    next_peer_id: u64,
}

impl UdpTransport {
    pub fn open(
        local_host: &str,
        local_port: u16,
        remote_host: Option<&str>,
        remote_port: Option<u16>,
    ) -> Result<Self, String> {
        let bind_addr = format!("{}:{}", local_host, local_port);
        let socket = StdUdpSocket::bind(&bind_addr).map_err(|error| match error.kind() {
            io::ErrorKind::AddrInUse => format!(
                "UDP port {} is already in use on {}. Choose another local port or stop the other listener.",
                local_port, local_host
            ),
            io::ErrorKind::PermissionDenied => format!(
                "Permission denied while binding UDP socket to {}. Try a port above 1024.",
                bind_addr
            ),
            _ => format!("Failed to bind UDP socket to {}: {}", bind_addr, error),
        })?;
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

        Ok(Self {
            socket,
            remote_addr,
            peers: Vec::new(),
            next_peer_id: 1,
        })
    }

    fn peer_for_addr(&mut self, addr: SocketAddr) -> TransportPeer {
        if let Some(peer) = self.peers.iter().find(|peer| peer.addr == addr) {
            return peer.info.clone();
        }

        let info = TransportPeer {
            id: format!("udp-{}", self.next_peer_id),
            addr: addr.to_string(),
        };
        self.next_peer_id += 1;
        self.peers.push(UdpPeer {
            addr,
            info: info.clone(),
        });
        info
    }

    fn addr_for_peer_id(&self, peer_id: &str) -> Option<SocketAddr> {
        self.peers
            .iter()
            .find(|peer| peer.info.id == peer_id)
            .map(|peer| peer.addr)
    }

    fn send_datagram(&self, addr: SocketAddr, data: &[u8]) -> io::Result<()> {
        let sent = self.socket.send_to(data, addr)?;
        if sent != data.len() {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "Failed to send complete datagram",
            ));
        }
        Ok(())
    }

    fn broadcast_addrs(&self) -> Vec<SocketAddr> {
        let mut addrs = self.peers.iter().map(|peer| peer.addr).collect::<Vec<_>>();
        if let Some(remote_addr) = self.remote_addr {
            if !addrs.contains(&remote_addr) {
                addrs.push(remote_addr);
            }
        }
        addrs
    }
}

impl Transport for UdpTransport {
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

    fn read_event(&mut self, buf: &mut [u8]) -> io::Result<TransportReadEvent> {
        match self.socket.recv_from(buf) {
            Ok((len, src)) => Ok(TransportReadEvent::Data {
                len,
                peer: Some(self.peer_for_addr(src)),
            }),
            Err(e) => {
                if e.kind() == io::ErrorKind::WouldBlock {
                    Ok(TransportReadEvent::NoData)
                } else {
                    Err(e)
                }
            }
        }
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        match self.remote_addr {
            Some(addr) => self.send_datagram(addr, data),
            None if self.peers.len() == 1 => self.send_datagram(self.peers[0].addr, data),
            None if self.peers.is_empty() => Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "No remote peer configured for UDP send",
            )),
            None => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "UDP send target is ambiguous; choose a peer or configure a remote address",
            )),
        }
    }

    fn write_all_to(&mut self, target: &TransportWriteTarget, data: &[u8]) -> io::Result<()> {
        match target {
            TransportWriteTarget::Default => self.write_all(data),
            TransportWriteTarget::Peer(peer_id) => {
                let Some(addr) = self.addr_for_peer_id(peer_id) else {
                    return Err(io::Error::new(
                        io::ErrorKind::NotConnected,
                        format!("UDP peer {} is not known", peer_id),
                    ));
                };
                self.send_datagram(addr, data)
            }
            TransportWriteTarget::Broadcast => {
                let addrs = self.broadcast_addrs();
                if addrs.is_empty() {
                    return Err(io::Error::new(
                        io::ErrorKind::NotConnected,
                        "No UDP peers or remote address available for broadcast",
                    ));
                }

                for addr in addrs {
                    self.send_datagram(addr, data)?;
                }
                Ok(())
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }

    fn peers(&self) -> Vec<TransportPeer> {
        let mut peers = self
            .peers
            .iter()
            .map(|peer| peer.info.clone())
            .collect::<Vec<_>>();
        peers.sort_by(|a, b| a.id.cmp(&b.id));
        peers
    }
}

#[cfg(test)]
#[path = "../../../test/rust/transport/udp.rs"]
mod tests;
