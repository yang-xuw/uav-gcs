pub mod file;
pub mod serial;
pub mod tcp_client;
pub mod tcp_server;
pub mod udp;

use crate::session::types::TransportConfig;
use std::io;

// ---------------------------------------------------------------------------
// Transport trait
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransportPeer {
    pub id: String,
    pub addr: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportReadEvent {
    NoData,
    Data {
        len: usize,
        peer: Option<TransportPeer>,
    },
    PeerConnected(TransportPeer),
    PeerDisconnected(TransportPeer),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportWriteTarget {
    Default,
    Peer(String),
    Broadcast,
}

pub trait Transport: Send {
    /// Read bytes from the transport into `buf`. Returns the number of bytes read.
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize>;

    /// Read the next transport event. Single-stream transports use the default
    /// implementation and return data without peer metadata.
    fn read_event(&mut self, buf: &mut [u8]) -> io::Result<TransportReadEvent> {
        match self.read(buf)? {
            0 => Ok(TransportReadEvent::NoData),
            len => Ok(TransportReadEvent::Data { len, peer: None }),
        }
    }

    /// Write all of `data` to the transport.
    fn write_all(&mut self, data: &[u8]) -> io::Result<()>;

    /// Write to a peer-aware target. Single-stream transports ignore the target.
    fn write_all_to(&mut self, _target: &TransportWriteTarget, data: &[u8]) -> io::Result<()> {
        self.write_all(data)
    }

    /// Flush any buffered output.
    fn flush(&mut self) -> io::Result<()>;

    fn flush_to(&mut self, _target: &TransportWriteTarget) -> io::Result<()> {
        self.flush()
    }

    fn peers(&self) -> Vec<TransportPeer> {
        Vec::new()
    }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

pub fn open_transport(config: &TransportConfig) -> Result<Box<dyn Transport>, String> {
    match config {
        TransportConfig::Serial { port, baud_rate } => {
            serial::SerialTransport::open(port, *baud_rate)
                .map(|t| Box::new(t) as Box<dyn Transport>)
        }
        TransportConfig::TcpClient { host, port } => {
            tcp_client::TcpClientTransport::open(host, *port)
                .map(|t| Box::new(t) as Box<dyn Transport>)
        }
        TransportConfig::TcpServer { host, port } => {
            tcp_server::TcpServerTransport::open(host, *port)
                .map(|t| Box::new(t) as Box<dyn Transport>)
        }
        TransportConfig::Udp {
            local_host,
            local_port,
            remote_host,
            remote_port,
        } => udp::UdpTransport::open(
            local_host,
            *local_port,
            remote_host.as_deref(),
            *remote_port,
        )
        .map(|t| Box::new(t) as Box<dyn Transport>),
        TransportConfig::File { path, .. } => {
            file::FileTransport::open(path).map(|t| Box::new(t) as Box<dyn Transport>)
        }
    }
}
