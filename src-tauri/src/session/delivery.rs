//! Credits bound serialized telemetry waiting for the frontend to apply it.
use super::memory::{MemoryBudget, MemoryStats};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Condvar, Mutex, Weak,
};
use std::time::{Duration, Instant};

const MAX_IN_FLIGHT_BYTES: usize = 32 * 1024 * 1024;
const MAX_WORKER_FLIGHT_BYTES: usize = 8 * 1024 * 1024;
const MAX_IN_FLIGHT_EVENTS: usize = 256;
const MAX_WORKER_EVENTS: usize = 32;
const ACK_TIMEOUT: Duration = Duration::from_secs(10);

struct Flight {
    generation: u64,
    bytes: usize,
}
#[derive(Default)]
struct Ledger {
    flights: HashMap<u64, Flight>,
    bytes: usize,
    parsers: HashMap<u64, usize>,
    workers: HashMap<u64, Weak<FlowInner>>,
    frontend_bytes: usize,
    memory: MemoryBudget,
}

#[derive(Default)]
pub(crate) struct EventDelivery {
    ledger: Mutex<Ledger>,
    wake: Condvar,
    sequence: AtomicU64,
    waits: AtomicU64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EventAcknowledgement {
    pub delivery_id: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeliveryStats {
    in_flight_events: usize,
    in_flight_bytes: usize,
    max_in_flight_bytes: usize,
    parser_bytes: usize,
    max_parser_bytes: usize,
    cache_budget_bytes: usize,
    memory: MemoryStats,
    waits: u64,
}

impl EventDelivery {
    pub(super) fn open(self: &Arc<Self>, generation: u64) -> ConnectionFlow {
        let flow = ConnectionFlow(Arc::new(FlowInner {
            pool: self.clone(),
            generation,
            stopped: AtomicBool::new(false),
            failure: Mutex::new(None),
        }));
        self.ledger
            .lock()
            .unwrap()
            .workers
            .insert(generation, Arc::downgrade(&flow.0));
        flow
    }

    pub(crate) fn acknowledge(&self, acknowledgements: Vec<EventAcknowledgement>) {
        let mut ledger = self.ledger.lock().unwrap();
        let mut rejected = Vec::new();
        for ack in acknowledgements {
            if let Some(flight) = ledger.flights.remove(&ack.delivery_id) {
                ledger.bytes -= flight.bytes;
                if let Some(error) = ack.error {
                    if let Some(flow) = ledger
                        .workers
                        .get(&flight.generation)
                        .and_then(Weak::upgrade)
                    {
                        *flow.failure.lock().unwrap() = Some(error);
                        flow.stopped.store(true, Ordering::Release);
                        // Keep upgraded references alive until the ledger is unlocked:
                        // dropping the last reference removes this worker from it.
                        rejected.push(flow);
                    }
                }
            }
        }
        drop(ledger);
        drop(rejected);
        self.wake.notify_all();
    }

    /// A new subscriber replaces a page that can no longer acknowledge earlier events.
    /// Release their credits so running workers do not stall until the timeout.
    pub(crate) fn forget_in_flight(&self) {
        let mut ledger = self.ledger.lock().unwrap();
        ledger.flights.clear();
        ledger.bytes = 0;
        drop(ledger);
        self.wake.notify_all();
    }

    pub(crate) fn report_frontend_cache(&self, bytes: Option<usize>) {
        if let Some(bytes) = bytes {
            self.ledger.lock().unwrap().frontend_bytes = bytes;
        }
    }

    pub(crate) fn stats(&self, frontend_bytes: Option<usize>) -> Result<DeliveryStats, String> {
        let mut ledger = self.ledger.lock().unwrap();
        if let Some(bytes) = frontend_bytes {
            ledger.frontend_bytes = bytes;
        }
        let parser_bytes = ledger.parsers.values().sum::<usize>();
        let retained = parser_bytes.saturating_add(ledger.frontend_bytes);
        let memory = ledger.memory.refresh(retained, true)?;
        Ok(DeliveryStats {
            in_flight_events: ledger.flights.len(),
            in_flight_bytes: ledger.bytes,
            max_in_flight_bytes: MAX_IN_FLIGHT_BYTES,
            parser_bytes,
            max_parser_bytes: memory
                .data_budget_bytes
                .saturating_sub(ledger.frontend_bytes),
            cache_budget_bytes: memory.data_budget_bytes.saturating_sub(parser_bytes),
            memory,
            waits: self.waits.load(Ordering::Relaxed),
        })
    }
}

struct FlowInner {
    pool: Arc<EventDelivery>,
    generation: u64,
    stopped: AtomicBool,
    failure: Mutex<Option<String>>,
}
impl Drop for FlowInner {
    fn drop(&mut self) {
        let mut ledger = self.pool.ledger.lock().unwrap();
        ledger.parsers.remove(&self.generation);
        ledger.workers.remove(&self.generation);
        // Already emitted events retain their credits until acknowledged.
        self.pool.wake.notify_all();
    }
}

#[derive(Clone)]
pub(super) struct ConnectionFlow(Arc<FlowInner>);
impl ConnectionFlow {
    pub(super) fn next_id(&self) -> u64 {
        self.0.pool.sequence.fetch_add(1, Ordering::Relaxed) + 1
    }
    pub(super) fn stopped(&self) -> bool {
        self.0.stopped.load(Ordering::Acquire)
    }
    pub(super) fn failure(&self) -> Option<String> {
        self.0.failure.lock().unwrap().clone()
    }
    pub(super) fn stop(&self) {
        // Synchronize with reserve's condition check to avoid a lost wakeup.
        let _ledger = self.0.pool.ledger.lock().unwrap();
        self.0.stopped.store(true, Ordering::Release);
        self.0.pool.wake.notify_all();
    }
    pub(super) fn fail(&self, message: String) -> String {
        *self.0.failure.lock().unwrap() = Some(message.clone());
        self.stop();
        message
    }

    pub(super) fn reserve(&self, id: u64, bytes: usize) -> Result<(), String> {
        if bytes > MAX_WORKER_FLIGHT_BYTES {
            return Err(self.fail("Telemetry event exceeds 8 MiB".into()));
        }
        let pool = &self.0.pool;
        let deadline = Instant::now() + ACK_TIMEOUT;
        let mut ledger = pool.ledger.lock().unwrap();
        loop {
            if self.stopped() {
                return Err("Session delivery stopped".into());
            }
            let worker_bytes: usize = ledger
                .flights
                .values()
                .filter(|flight| flight.generation == self.0.generation)
                .map(|flight| flight.bytes)
                .sum();
            let worker_events = ledger
                .flights
                .values()
                .filter(|flight| flight.generation == self.0.generation)
                .count();
            if ledger.bytes + bytes <= MAX_IN_FLIGHT_BYTES
                && worker_bytes + bytes <= MAX_WORKER_FLIGHT_BYTES
                && ledger.flights.len() < MAX_IN_FLIGHT_EVENTS
                && worker_events < MAX_WORKER_EVENTS
            {
                ledger.flights.insert(
                    id,
                    Flight {
                        generation: self.0.generation,
                        bytes,
                    },
                );
                ledger.bytes += bytes;
                return Ok(());
            }
            if Instant::now() >= deadline {
                drop(ledger);
                return Err(self.fail("Frontend telemetry acknowledgement timed out; session stopped to bound queued data".into()));
            }
            pool.waits.fetch_add(1, Ordering::Relaxed);
            ledger = pool
                .wake
                .wait_timeout(ledger, deadline.saturating_duration_since(Instant::now()))
                .unwrap()
                .0;
        }
    }

    pub(super) fn release(&self, id: u64) {
        self.0.pool.acknowledge(vec![EventAcknowledgement {
            delivery_id: id,
            error: None,
        }]);
    }

    pub(super) fn observe_parser_bytes(&self, bytes: usize) -> Result<(), String> {
        let mut ledger = self.0.pool.ledger.lock().unwrap();
        let others: usize = ledger
            .parsers
            .iter()
            .filter(|(id, _)| **id != self.0.generation)
            .map(|(_, bytes)| bytes)
            .sum();
        let previous = ledger.parsers.get(&self.0.generation).copied().unwrap_or(0);
        let retained = others
            .saturating_add(previous)
            .saturating_add(ledger.frontend_bytes);
        let memory = match ledger.memory.refresh(retained, false) {
            Ok(memory) => memory,
            Err(error) => {
                drop(ledger);
                return Err(self.fail(error));
            }
        };
        let next = others
            .saturating_add(bytes)
            .saturating_add(ledger.frontend_bytes);
        if bytes > previous && next > memory.data_budget_bytes {
            drop(ledger);
            return Err(self.fail(format!(
                "Available memory budget reached; loading stopped. System available: {} MiB; reserved: {} MiB. Close other logs or applications and retry.",
                memory.available_bytes / 1048576, memory.reserve_bytes / 1048576,
            )));
        }
        ledger.parsers.insert(self.0.generation, bytes);
        Ok(())
    }
}

#[cfg(test)]
#[path = "../../../test/rust/session/delivery.rs"]
mod tests;
