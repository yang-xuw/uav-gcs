use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};

use crate::transport::{Transport, TransportPeer, TransportReadEvent, TransportWriteTarget};

struct TcpServerPeer {
    info: TransportPeer,
    stream: TcpStream,
}

pub struct TcpServerTransport {
    listener: TcpListener,
    peers: Vec<TcpServerPeer>,
    next_peer_id: u64,
    next_read_index: usize,
}

impl TcpServerTransport {
    pub fn open(host: &str, port: u16) -> Result<Self, String> {
        let bind_addr = format!("{}:{}", host, port);
        let listener = TcpListener::bind(&bind_addr).map_err(|error| match error.kind() {
            io::ErrorKind::AddrInUse => format!(
                "TCP server port {} is already in use on {}. Choose another port or stop the other server.",
                port, host
            ),
            io::ErrorKind::PermissionDenied => format!(
                "Permission denied while binding TCP server to {}. Try a port above 1024.",
                bind_addr
            ),
            _ => format!("Failed to bind TCP server to {}: {}", bind_addr, error),
        })?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set TCP server nonblocking: {}", e))?;

        Ok(Self {
            listener,
            peers: Vec::new(),
            next_peer_id: 1,
            next_read_index: 0,
        })
    }

    fn accept_one(&mut self) -> io::Result<Option<TransportPeer>> {
        match self.listener.accept() {
            Ok((stream, peer_addr)) => {
                stream.set_nonblocking(true)?;
                stream.set_nodelay(true)?;

                let info = TransportPeer {
                    id: format!("tcp-{}", self.next_peer_id),
                    addr: peer_addr.to_string(),
                };
                self.next_peer_id += 1;
                self.peers.push(TcpServerPeer {
                    info: info.clone(),
                    stream,
                });
                Ok(Some(info))
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(None),
            Err(e) => Err(e),
        }
    }

    fn remove_peer_at(&mut self, index: usize) -> TransportPeer {
        let peer = self.peers.remove(index);
        if self.peers.is_empty() {
            self.next_read_index = 0;
        } else if self.next_read_index > index {
            self.next_read_index -= 1;
        } else if self.next_read_index >= self.peers.len() {
            self.next_read_index = 0;
        }
        peer.info
    }

    fn write_peer(stream: &mut TcpStream, data: &[u8]) -> io::Result<()> {
        stream.write_all(data)
    }

    fn flush_peer(stream: &mut TcpStream) -> io::Result<()> {
        stream.flush()
    }

    fn write_all_connected<F>(&mut self, mut op: F) -> io::Result<()>
    where
        F: FnMut(&mut TcpStream) -> io::Result<()>,
    {
        if self.peers.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "No TCP clients connected",
            ));
        }

        let mut index = 0;
        let mut delivered = 0usize;
        let mut first_error: Option<io::Error> = None;

        while index < self.peers.len() {
            match op(&mut self.peers[index].stream) {
                Ok(()) => {
                    delivered += 1;
                    index += 1;
                }
                Err(e) if is_peer_disconnect(e.kind()) => {
                    self.remove_peer_at(index);
                }
                Err(e) => {
                    if first_error.is_none() {
                        first_error = Some(e);
                    }
                    index += 1;
                }
            }
        }

        if delivered > 0 {
            Ok(())
        } else {
            Err(first_error.unwrap_or_else(|| {
                io::Error::new(io::ErrorKind::NotConnected, "No TCP clients connected")
            }))
        }
    }

    fn write_one_peer<F>(&mut self, peer_id: &str, op: F) -> io::Result<()>
    where
        F: FnOnce(&mut TcpStream) -> io::Result<()>,
    {
        let Some(index) = self.peers.iter().position(|peer| peer.info.id == peer_id) else {
            return Err(io::Error::new(
                io::ErrorKind::NotConnected,
                format!("TCP client {} is not connected", peer_id),
            ));
        };

        match op(&mut self.peers[index].stream) {
            Ok(()) => Ok(()),
            Err(e) if is_peer_disconnect(e.kind()) => {
                self.remove_peer_at(index);
                Err(e)
            }
            Err(e) => Err(e),
        }
    }
}

impl Transport for TcpServerTransport {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            match self.read_event(buf)? {
                TransportReadEvent::NoData => return Ok(0),
                TransportReadEvent::Data { len, .. } => return Ok(len),
                TransportReadEvent::PeerConnected(_) | TransportReadEvent::PeerDisconnected(_) => {}
            }
        }
    }

    fn read_event(&mut self, buf: &mut [u8]) -> io::Result<TransportReadEvent> {
        if let Some(info) = self.accept_one()? {
            return Ok(TransportReadEvent::PeerConnected(info));
        }

        if self.peers.is_empty() {
            return Ok(TransportReadEvent::NoData);
        }

        let peer_count = self.peers.len();
        let start = self.next_read_index % peer_count;

        for offset in 0..peer_count {
            let index = (start + offset) % self.peers.len();
            let result = {
                let peer = &mut self.peers[index];
                peer.stream.read(buf)
            };

            match result {
                Ok(0) => {
                    let info = self.remove_peer_at(index);
                    return Ok(TransportReadEvent::PeerDisconnected(info));
                }
                Ok(len) => {
                    let info = self.peers[index].info.clone();
                    self.next_read_index = (index + 1) % self.peers.len();
                    return Ok(TransportReadEvent::Data {
                        len,
                        peer: Some(info),
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(e) if is_peer_disconnect(e.kind()) => {
                    let info = self.remove_peer_at(index);
                    return Ok(TransportReadEvent::PeerDisconnected(info));
                }
                Err(e) => return Err(e),
            }
        }

        Ok(TransportReadEvent::NoData)
    }

    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        self.write_all_to(&TransportWriteTarget::Default, data)
    }

    fn write_all_to(&mut self, target: &TransportWriteTarget, data: &[u8]) -> io::Result<()> {
        match target {
            TransportWriteTarget::Default | TransportWriteTarget::Broadcast => {
                self.write_all_connected(|stream| Self::write_peer(stream, data))
            }
            TransportWriteTarget::Peer(peer_id) => {
                self.write_one_peer(peer_id, |stream| Self::write_peer(stream, data))
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        self.flush_to(&TransportWriteTarget::Default)
    }

    fn flush_to(&mut self, target: &TransportWriteTarget) -> io::Result<()> {
        match target {
            TransportWriteTarget::Default | TransportWriteTarget::Broadcast => {
                self.write_all_connected(Self::flush_peer)
            }
            TransportWriteTarget::Peer(peer_id) => self.write_one_peer(peer_id, Self::flush_peer),
        }
    }

    fn peers(&self) -> Vec<TransportPeer> {
        self.peers.iter().map(|peer| peer.info.clone()).collect()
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

    fn wait_for_data(transport: &mut TcpServerTransport, buf: &mut [u8]) -> (usize, TransportPeer) {
        let deadline = Instant::now() + Duration::from_secs(1);
        loop {
            match transport.read_event(buf).unwrap() {
                TransportReadEvent::Data {
                    len,
                    peer: Some(peer),
                } => return (len, peer),
                TransportReadEvent::NoData
                | TransportReadEvent::PeerConnected(_)
                | TransportReadEvent::PeerDisconnected(_) => {}
                TransportReadEvent::Data { peer: None, .. } => panic!("expected peer data"),
            }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
    }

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
        let (n, peer) = wait_for_data(&mut transport, &mut buf);
        assert_eq!(&buf[..n], b"abc");

        transport
            .write_all_to(&TransportWriteTarget::Peer(peer.id), b"ok")
            .unwrap();
        let mut reply = [0u8; 2];
        client.read_exact(&mut reply).unwrap();
        assert_eq!(&reply, b"ok");
    }

    #[test]
    fn reads_multiple_clients_and_broadcasts() {
        let mut transport = TcpServerTransport::open("127.0.0.1", 0).unwrap();
        let addr = transport.listener.local_addr().unwrap();
        let mut client_a = TcpStream::connect(addr).unwrap();
        let mut client_b = TcpStream::connect(addr).unwrap();
        client_a
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        client_b
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();

        client_a.write_all(b"a").unwrap();
        client_b.write_all(b"b").unwrap();

        let mut buf = [0u8; 8];
        let (first_len, first_peer) = wait_for_data(&mut transport, &mut buf);
        let first_data = buf[..first_len].to_vec();
        let (second_len, second_peer) = wait_for_data(&mut transport, &mut buf);
        let second_data = buf[..second_len].to_vec();

        assert_ne!(first_peer.id, second_peer.id);
        assert!(first_data == b"a" || first_data == b"b");
        assert!(second_data == b"a" || second_data == b"b");
        assert_ne!(first_data, second_data);

        transport
            .write_all_to(&TransportWriteTarget::Broadcast, b"ok")
            .unwrap();

        let mut reply_a = [0u8; 2];
        let mut reply_b = [0u8; 2];
        client_a.read_exact(&mut reply_a).unwrap();
        client_b.read_exact(&mut reply_b).unwrap();
        assert_eq!(&reply_a, b"ok");
        assert_eq!(&reply_b, b"ok");
    }

    #[test]
    fn reports_port_conflict_clearly() {
        let first = TcpServerTransport::open("127.0.0.1", 0).unwrap();
        let port = first.listener.local_addr().unwrap().port();
        let error = TcpServerTransport::open("127.0.0.1", port)
            .err()
            .expect("second server should not bind the same port");

        assert!(error.contains("already in use"));
        assert!(error.contains(&port.to_string()));
    }
}
