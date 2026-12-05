pub mod events;
pub mod hlg;
pub mod hlog;
pub mod line_csv;
pub mod mavlink;
mod memory;
mod message_history;
pub mod raw;
pub mod registry;
pub mod samples;
pub mod ulg;

use events::ProtocolEvent;
pub use samples::{ChannelSamples, ChannelSeries};

use crate::session::types::{
    ChannelDescriptor, DecodedMessage, ProtocolCommandRequest, SessionLogEntry,
};

// ---------------------------------------------------------------------------
// Protocol output — the result of feeding bytes into a protocol adapter
// ---------------------------------------------------------------------------

#[derive(Debug, Default)]
pub struct ProtocolOutput {
    pub decoded_messages: Vec<DecodedMessage>,
    pub new_channels: Vec<ChannelDescriptor>,
    pub channel_samples: ChannelSamples,
    pub logs: Vec<SessionLogEntry>,
    pub protocol_events: Vec<ProtocolEvent>,
    /// Byte frames to send through the transport (for on_idle-driven TX like
    /// retry LOG_REQUEST_DATA and LOG_REQUEST_END).
    pub pending_tx: Vec<Vec<u8>>,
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
            && self.protocol_events.is_empty()
            && self.pending_tx.is_empty()
    }

    /// Appends a later output; each kind of output keeps its order.
    pub fn append(&mut self, other: ProtocolOutput) {
        self.decoded_messages.extend(other.decoded_messages);
        self.new_channels.extend(other.new_channels);
        self.channel_samples.append(other.channel_samples);
        self.logs.extend(other.logs);
        self.protocol_events.extend(other.protocol_events);
        self.pending_tx.extend(other.pending_tx);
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
// Input completeness (for finite-source sessions like file)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputCompleteness {
    Complete,
    Partial,
}

/// Output produced when a finite input source reaches EOF.
pub struct InputCloseOutput {
    /// Any remaining parsed output.
    pub output: ProtocolOutput,
    /// Whether the input was fully consumed or truncated.
    pub completeness: InputCompleteness,
}

// ---------------------------------------------------------------------------
// Protocol adapter trait
// ---------------------------------------------------------------------------

pub trait ProtocolAdapter: Send {
    fn retained_memory_bytes(&self) -> usize {
        0
    }
    /// Called when a session using this adapter becomes connected.
    fn on_connect(&mut self) -> Result<(), String> {
        Ok(())
    }

    /// Called for each received byte chunk. Returns decoded output.
    fn on_rx(&mut self, bytes: &[u8], timestamp_ms: u64) -> ProtocolOutput;

    /// Build one or more byte buffers to send for a protocol-specific command.
    /// Each entry in the returned Vec is a separate frame/packet to send.
    fn build_tx(&mut self, request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String>;

    /// Called periodically by the live worker loop (not the file worker) to
    /// let the adapter drive timeout-based behavior such as catalog completion
    /// detection and download retry scheduling.
    fn on_idle(&mut self, _timestamp_ms: u64) -> ProtocolOutput {
        ProtocolOutput::new()
    }

    /// Called when the input stream ends (EOF for file sessions).
    /// Returns any remaining output and whether the input was complete or partial.
    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        Ok(InputCloseOutput {
            output: ProtocolOutput::new(),
            completeness: InputCompleteness::Complete,
        })
    }

    /// Whether the adapter has a complete buffered unit it can parse without
    /// reading more bytes. File sessions use this to drain parsers that retain
    /// data internally and may not emit output for every parsed record.
    fn has_pending_input(&self) -> bool {
        false
    }

    /// Decode one original file record selected by ordinal or source timestamp.
    fn query_message(
        &self,
        _request: &crate::session::types::SessionMessageQueryRequest,
    ) -> Result<crate::session::types::SessionMessageQueryResponse, String> {
        Err("This source does not support message history queries".into())
    }

    /// Attach the source path for on-demand message history decoding.
    fn set_source_path(&mut self, _path: std::path::PathBuf) {}

    /// Set the download root directory for remote-log operations.
    /// Only relevant for parsers that support remote-log retrieval.
    fn set_download_root(&mut self, _root: std::path::PathBuf) {}

    /// Called when the session disconnects.
    fn on_disconnect(&mut self) {}
}
