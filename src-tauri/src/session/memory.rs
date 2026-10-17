//! A shared growth allowance based on physical memory currently available to the OS.
use serde::Serialize;
use std::time::{Duration, Instant};
use sysinfo::System;

const GIB: u64 = 1024 * 1024 * 1024;
const SAMPLE_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone, Copy)]
pub(super) struct SystemMemory {
    pub total: u64,
    pub available: u64,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MemoryStats {
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub reserve_bytes: u64,
    pub data_budget_bytes: usize,
}

fn allocation_budget(memory: SystemMemory, retained: usize) -> Result<MemoryStats, String> {
    if memory.total == 0 || memory.available > memory.total {
        return Err("Could not read valid system memory information".into());
    }
    let reserve = (memory.total / 10).max(2 * GIB);
    // Keep one third of remaining headroom for chart arrays, decoding and other temporary work.
    let growth = memory.available.saturating_sub(reserve) / 3 * 2;
    Ok(MemoryStats {
        total_bytes: memory.total,
        available_bytes: memory.available,
        reserve_bytes: reserve,
        // Available memory already excludes our retained data. Add it back only to express an absolute budget.
        data_budget_bytes: retained.saturating_add(usize::try_from(growth).unwrap_or(usize::MAX)),
    })
}

pub(super) struct MemoryBudget {
    read: Box<dyn FnMut() -> SystemMemory + Send>,
    sampled_at: Option<Instant>,
    snapshot: Option<MemoryStats>,
}

impl Default for MemoryBudget {
    fn default() -> Self {
        let mut system = System::new();
        Self::new(move || {
            system.refresh_memory();
            let mut reading = SystemMemory {
                total: system.total_memory(),
                available: system.available_memory(),
            };
            if let Some(limits) = system.cgroup_limits() {
                if limits.total_memory < reading.total {
                    reading.total = limits.total_memory;
                    reading.available = reading.available.min(limits.free_memory);
                }
            }
            reading
        })
    }
}

impl MemoryBudget {
    pub(super) fn new(read: impl FnMut() -> SystemMemory + Send + 'static) -> Self {
        Self {
            read: Box::new(read),
            sampled_at: None,
            snapshot: None,
        }
    }

    pub(super) fn refresh(&mut self, retained: usize, force: bool) -> Result<MemoryStats, String> {
        if force
            || self
                .sampled_at
                .map_or(true, |time| time.elapsed() >= SAMPLE_INTERVAL)
        {
            self.snapshot = Some(allocation_budget((self.read)(), retained)?);
            self.sampled_at = Some(Instant::now());
        }
        self.snapshot
            .ok_or_else(|| "System memory has not been measured".into())
    }
}

#[cfg(test)]
#[path = "../../../test/rust/session/memory.rs"]
mod tests;
