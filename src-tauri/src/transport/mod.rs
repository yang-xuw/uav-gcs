pub mod file;
pub mod serial;
pub mod tcp_client;
pub mod udp;

use crate::session::types::TransportConfig;
use std::io;

// ---------------------------------------------------------------------------
// Transport trait
// ---------------------------------------------------------------------------

pub trait Transport: Send {
    /// Returns the transport kind identifier (e.g. "serial", "tcp-client", "udp").
    fn kind(&self) -> &'static str;

    /// Read bytes from the transport into `buf`. Returns the number of bytes read.
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize>;

    /// Write all of `data` to the transport.
    fn write_all(&mut self, data: &[u8]) -> io::Result<()>;

    /// Flush any buffered output.
    fn flush(&mut self) -> io::Result<()>;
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
