use super::*;
use crate::protocol::{InputCloseOutput, ProtocolTxRequest};
use std::io;

struct Source {
    remaining: usize,
    reads: usize,
}
impl Transport for Source {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.reads += 1;
        if self.remaining == 0 {
            return Ok(0);
        }
        self.remaining -= 1;
        buf[0] = 1;
        Ok(1)
    }
    fn write_all(&mut self, _: &[u8]) -> io::Result<()> {
        unreachable!()
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct Parser {
    batches: usize,
    pending: usize,
    closed: bool,
}
impl ProtocolAdapter for Parser {
    fn on_rx(&mut self, bytes: &[u8], _: u64) -> ProtocolOutput {
        self.batches += 1;
        if !bytes.is_empty() {
            self.pending = 100;
        } else {
            self.pending = self.pending.saturating_sub(1);
        }
        ProtocolOutput::new()
    }
    fn has_pending_input(&self) -> bool {
        self.pending > 0
    }
    fn build_tx(&mut self, _: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        unreachable!()
    }
    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        self.closed = true;
        Ok(InputCloseOutput {
            output: ProtocolOutput::new(),
            completeness: InputCompleteness::Complete,
        })
    }
}

#[test]
fn cancels_before_the_first_read() {
    let mut source = Source {
        remaining: 1000,
        reads: 0,
    };
    let mut parser = Parser {
        batches: 0,
        pending: 0,
        closed: false,
    };
    assert_eq!(
        read_file_source(&mut source, &mut parser, || true, |_| {}, |_| Ok(())).unwrap(),
        None
    );
    assert_eq!(source.reads, 0);
    assert!(!parser.closed);
}

#[test]
fn cancels_during_parser_drain_even_when_batches_emit_no_data() {
    let mut source = Source {
        remaining: 1000,
        reads: 0,
    };
    let mut parser = Parser {
        batches: 0,
        pending: 0,
        closed: false,
    };
    let mut checks = 0;
    let result = read_file_source(
        &mut source,
        &mut parser,
        || {
            checks += 1;
            checks == 4
        },
        |_| {},
        |_| Ok(()),
    )
    .unwrap();
    assert_eq!(result, None);
    assert_eq!(source.reads, 1);
    assert_eq!(parser.batches, 3);
    assert!(!parser.closed);
}

#[test]
fn drains_complete_input_before_finalizing() {
    let mut source = Source {
        remaining: 2,
        reads: 0,
    };
    let mut parser = Parser {
        batches: 0,
        pending: 0,
        closed: false,
    };
    assert_eq!(
        read_file_source(&mut source, &mut parser, || false, |_| {}, |_| Ok(())).unwrap(),
        Some(InputCompleteness::Complete)
    );
    assert_eq!(parser.pending, 0);
    assert!(parser.closed);
}

#[test]
fn stops_reading_when_the_parser_memory_reservation_is_refused() {
    let mut source = Source {
        remaining: 1000,
        reads: 0,
    };
    let mut parser = Parser {
        batches: 0,
        pending: 0,
        closed: false,
    };
    let result = read_file_source(
        &mut source,
        &mut parser,
        || false,
        |_| {},
        |_| Err("parser budget exceeded".into()),
    );
    assert_eq!(result.unwrap_err(), "parser budget exceeded");
    assert_eq!(source.reads, 1);
    assert!(!parser.closed);
}

/// Emits one sample per input byte, numbered in read order.
struct SampleParser {
    next: usize,
}
impl ProtocolAdapter for SampleParser {
    fn on_rx(&mut self, bytes: &[u8], _: u64) -> ProtocolOutput {
        let mut output = ProtocolOutput::new();
        for _ in bytes {
            output
                .channel_samples
                .push("v", self.next as f64, self.next as f64);
            self.next += 1;
        }
        output
    }
    fn build_tx(&mut self, _: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String> {
        unreachable!()
    }
    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> {
        Ok(InputCloseOutput {
            output: ProtocolOutput::new(),
            completeness: InputCompleteness::Complete,
        })
    }
}

/// Serves `chunks` reads of `size` bytes, then fails if `fail` is set.
struct ChunkSource {
    chunks: usize,
    size: usize,
    fail: bool,
}
impl Transport for ChunkSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.chunks == 0 {
            return if self.fail {
                Err(io::Error::other("disk removed"))
            } else {
                Ok(0)
            };
        }
        self.chunks -= 1;
        buf[..self.size].fill(1);
        Ok(self.size)
    }
    fn write_all(&mut self, _: &[u8]) -> io::Result<()> {
        unreachable!()
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn emitted_sample_counts(
    source: &mut ChunkSource,
) -> (
    Result<Option<InputCompleteness>, String>,
    Vec<usize>,
    Vec<f64>,
) {
    let mut parser = SampleParser { next: 0 };
    let mut counts = Vec::new();
    let mut values = Vec::new();
    let result = read_file_source(
        source,
        &mut parser,
        || false,
        |output| {
            counts.push(output.channel_samples.len());
            values.extend(
                output
                    .channel_samples
                    .samples()
                    .iter()
                    .map(|sample| sample.value),
            );
        },
        |_| Ok(()),
    );
    (result, counts, values)
}

#[test]
fn combines_small_parser_batches_into_frame_sized_outputs_in_order() {
    let size = 1000;
    let chunks = SAMPLE_FRAME_LIMIT / size * 2 + 3;
    let mut source = ChunkSource {
        chunks,
        size,
        fail: false,
    };
    let (result, counts, values) = emitted_sample_counts(&mut source);
    assert_eq!(result.unwrap(), Some(InputCompleteness::Complete));
    let per_output = SAMPLE_FRAME_LIMIT.div_ceil(size) * size;
    assert_eq!(
        counts,
        vec![per_output, per_output, chunks * size - 2 * per_output]
    );
    assert_eq!(
        values,
        (0..chunks * size)
            .map(|value| value as f64)
            .collect::<Vec<_>>()
    );
}

#[test]
fn a_read_error_still_publishes_the_data_read_before_it() {
    let mut source = ChunkSource {
        chunks: 3,
        size: 10,
        fail: true,
    };
    let (result, counts, _) = emitted_sample_counts(&mut source);
    assert_eq!(result.unwrap_err(), "File read error: disk removed");
    assert_eq!(counts, vec![30]);
}
