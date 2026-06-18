pub mod mavlink;
pub mod raw;
pub mod registry;

use crate::session::types::{
    ChannelDescriptor, ChannelSample, DecodedMessage, ParserCapabilities, SessionLogEntry,
    ProtocolCommandRequest,
};

// ---------------------------------------------------------------------------
// Protocol output — the result of feeding bytes into a protocol adapter
// ---------------------------------------------------------------------------

#[derive(Debug, Default)]
pub struct ProtocolOutput {
    pub decoded_messages: Vec<DecodedMessage>,
    pub new_channels: Vec<ChannelDescriptor>,
    pub channel_samples: Vec<ChannelSample>,
    pub logs: Vec<SessionLogEntry>,
}

impl ProtocolOutput {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.decoded_messages.is_empty()
            && self.new_channels.is_empty()
            && self.channel_samples.is_empty()
            && self.logs.is_empty()
    }
}

// ---------------------------------------------------------------------------
// Protocol TX request — what the protocol adapter sees for outgoing commands
// ---------------------------------------------------------------------------

pub struct ProtocolTxRequest {
    pub command_id: String,
    pub payload: Option<serde_json::Value>,
}

impl From<ProtocolCommandRequest> for ProtocolTxRequest {
    fn from(req: ProtocolCommandRequest) -> Self {
        Self {
            command_id: req.command_id,
            payload: req.payload,
        }
    }
}

// ---------------------------------------------------------------------------
// Protocol adapter trait
// ---------------------------------------------------------------------------

pub trait ProtocolAdapter: Send {
    /// Protocol identifier (e.g. "raw", "mavlink", "hlog").
    fn id(&self) -> &'static str;

    /// Human-readable display name.
    fn display_name(&self) -> &'static str;

    /// Capabilities of this parser.
    fn capabilities(&self) -> ParserCapabilities;

    /// Called when a session using this adapter becomes connected.
    fn on_connect(&mut self) -> Result<(), String> {
        Ok(())
    }

    /// Called for each received byte chunk. Returns decoded output.
    fn on_rx(&mut self, bytes: &[u8], timestamp_ms: u64) -> ProtocolOutput;

    /// Build one or more byte buffers to send for a protocol-specific command.
    /// Each entry in the returned Vec is a separate frame/packet to send.
    fn build_tx(&mut self, request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String>;

    /// Called when the session disconnects.
    fn on_disconnect(&mut self) {}
}
