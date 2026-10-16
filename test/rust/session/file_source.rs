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
