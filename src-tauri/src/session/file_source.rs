//! Bounded, cancellable parsing of a finite source, independent of Tauri.

use crate::protocol::{InputCompleteness, ProtocolAdapter, ProtocolOutput};
use crate::transport::Transport;

use super::sample_frame::SAMPLE_FRAME_LIMIT;

/// Combines consecutive parser batches into about one sample frame. A 64 KiB read
/// yields only a few thousand samples, and every frontend message has a fixed IPC
/// cost. Each kind of output keeps its order, as it does within one parser batch.
#[derive(Default)]
struct PendingOutput(ProtocolOutput);

impl PendingOutput {
    fn push(&mut self, output: ProtocolOutput, emit: &mut impl FnMut(ProtocolOutput)) {
        self.0.append(output);
        if self.0.channel_samples.len() >= SAMPLE_FRAME_LIMIT {
            self.flush(emit);
        }
    }

    fn flush(&mut self, emit: &mut impl FnMut(ProtocolOutput)) {
        if !self.0.is_empty() {
            emit(std::mem::take(&mut self.0));
        }
    }
}

/// `None` means cancelled. Check between chunks and parser drain batches so a
/// large file never delays cancellation until EOF. The caller owns cleanup.
/// Cancellation and a refused memory reservation discard unsent output; read and
/// parser errors first emit the data read before them.
pub(super) fn read_file_source(
    transport: &mut dyn Transport,
    parser: &mut dyn ProtocolAdapter,
    mut cancelled: impl FnMut() -> bool,
    mut emit: impl FnMut(ProtocolOutput),
    mut observe_memory: impl FnMut(usize) -> Result<(), String>,
) -> Result<Option<InputCompleteness>, String> {
    let mut buffer = vec![0u8; 65536];
    let mut pending = PendingOutput::default();
    loop {
        if cancelled() {
            return Ok(None);
        }
        let len = match transport.read(&mut buffer) {
            Ok(len) => len,
            Err(error) => {
                pending.flush(&mut emit);
                return Err(format!("File read error: {error}"));
            }
        };
        if len == 0 {
            break;
        }
        let output = parser.on_rx(&buffer[..len], 0);
        observe_memory(parser.retained_memory_bytes())?;
        pending.push(output, &mut emit);

        loop {
            if cancelled() {
                return Ok(None);
            }
            let output = parser.on_rx(&[], 0);
            observe_memory(parser.retained_memory_bytes())?;
            let empty = output.is_empty();
            if !empty {
                pending.push(output, &mut emit);
            }
            if empty && !parser.has_pending_input() {
                break;
            }
        }
    }
    if cancelled() {
        return Ok(None);
    }
    let closed = match parser.on_input_closed() {
        Ok(closed) => closed,
        Err(error) => {
            pending.flush(&mut emit);
            return Err(error);
        }
    };
    observe_memory(parser.retained_memory_bytes())?;
    pending.push(closed.output, &mut emit);
    pending.flush(&mut emit);
    Ok(Some(closed.completeness))
}

#[cfg(test)]
#[path = "../../../test/rust/session/file_source.rs"]
mod tests;
