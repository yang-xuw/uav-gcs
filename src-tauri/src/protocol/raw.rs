use crate::protocol::{ProtocolAdapter, ProtocolOutput, ProtocolTxRequest};

/// Raw protocol adapter — no structured decoding.
/// Emits no decoded messages, no numeric channels.
/// Accepts outgoing raw TX requests by forwarding them as-is.
pub struct RawAdapter;

impl ProtocolAdapter for RawAdapter {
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
