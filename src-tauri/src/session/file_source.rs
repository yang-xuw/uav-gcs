//! Bounded, cancellable parsing of a finite source, independent of Tauri.

use crate::protocol::{InputCompleteness, ProtocolAdapter, ProtocolOutput};
use crate::transport::Transport;

/// `None` means cancelled. Check between chunks and parser drain batches so a
/// large file never delays cancellation until EOF. The caller owns cleanup.
pub(super) fn read_file_source(
    transport: &mut dyn Transport,
    parser: &mut dyn ProtocolAdapter,
    mut cancelled: impl FnMut() -> bool,
    mut emit: impl FnMut(ProtocolOutput),
    mut observe_memory: impl FnMut(usize) -> Result<(), String>,
) -> Result<Option<InputCompleteness>, String> {
    let mut buffer = vec![0u8; 65536];
    loop {
        if cancelled() {
            return Ok(None);
        }
        let len = transport
            .read(&mut buffer)
            .map_err(|error| format!("File read error: {error}"))?;
        if len == 0 {
            break;
        }
        let output = parser.on_rx(&buffer[..len], 0);
        observe_memory(parser.retained_memory_bytes())?;
        emit(output);

        loop {
            if cancelled() {
                return Ok(None);
            }
            let output = parser.on_rx(&[], 0);
            observe_memory(parser.retained_memory_bytes())?;
            let empty = output.is_empty();
            if !empty {
                emit(output);
            }
            if empty && !parser.has_pending_input() {
                break;
            }
        }
    }
    if cancelled() {
        return Ok(None);
    }
    let closed = parser.on_input_closed()?;
    observe_memory(parser.retained_memory_bytes())?;
    emit(closed.output);
    Ok(Some(closed.completeness))
}

#[cfg(test)]
#[path = "../../../test/rust/session/file_source.rs"]
mod tests;
