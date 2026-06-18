use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};
use crate::session::types::ParserCapabilities;

/// Raw protocol adapter — no structured decoding.
/// Emits no decoded messages, no numeric channels.
/// Accepts outgoing raw TX requests by forwarding them as-is.
pub struct RawAdapter;

impl ProtocolAdapter for RawAdapter {
    fn id(&self) -> &'static str {
        "raw"
    }

    fn display_name(&self) -> &'static str {
        "Raw"
    }

    fn capabilities(&self) -> ParserCapabilities {
        ParserCapabilities {
            decoded_view: false,
            numeric_channels: false,
            protocol_panel: None,
            tx_templates: false,
        }
    }

    fn on_connect(&mut self) -> Result<(), String> {
        Ok(())
    }

    fn on_rx(&mut self, _bytes: &[u8], _timestamp_ms: u64) -> ProtocolOutput {
        // Raw parser produces no decoded output — raw frames are emitted
        // by the session manager directly from transport reads.
        ProtocolOutput::new()
    }

    fn build_tx(&mut self, _request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        // Raw sessions don't use protocol commands — raw text/hex/bytes
        // are handled directly by the session manager.
        Err("Raw parser does not support protocol commands".into())
    }
}
