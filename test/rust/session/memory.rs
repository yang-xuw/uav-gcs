use super::*;

#[test]
fn uses_available_memory_with_system_and_working_reserves() {
    let info = allocation_budget(
        SystemMemory {
            total: 32 * GIB,
            available: 24 * GIB,
        },
        3 * GIB as usize,
    )
    .unwrap();
    assert_eq!(info.reserve_bytes, 32 * GIB / 10);
    assert_eq!(
        info.data_budget_bytes as u64,
        3 * GIB + (24 * GIB - info.reserve_bytes) / 3 * 2
    );
    assert!(info.data_budget_bytes > 16 * GIB as usize);
}

#[test]
fn existing_allocations_are_not_subtracted_from_available_memory_twice() {
    let info = allocation_budget(
        SystemMemory {
            total: 32 * GIB,
            available: 4 * GIB,
        },
        16 * GIB as usize,
    )
    .unwrap();
    assert!(info.data_budget_bytes > 16 * GIB as usize);
    assert!(info.data_budget_bytes < 17 * GIB as usize);
}

#[test]
fn memory_pressure_prevents_growth_without_revoking_existing_data() {
    let info = allocation_budget(
        SystemMemory {
            total: 8 * GIB,
            available: GIB / 4,
        },
        GIB as usize,
    )
    .unwrap();
    assert_eq!(info.reserve_bytes, 2 * GIB);
    assert_eq!(info.data_budget_bytes, GIB as usize);
}

#[test]
fn a_refresh_adapts_to_other_applications_releasing_memory() {
    let mut available = 4 * GIB;
    let mut budget = MemoryBudget::new(move || {
        let result = SystemMemory {
            total: 32 * GIB,
            available,
        };
        available += 8 * GIB;
        result
    });
    let first = budget.refresh(0, true).unwrap();
    assert_eq!(
        budget.refresh(0, false).unwrap().data_budget_bytes,
        first.data_budget_bytes
    );
    assert!(budget.refresh(0, true).unwrap().data_budget_bytes > first.data_budget_bytes);
}

#[test]
fn invalid_system_readings_do_not_grant_unlimited_memory() {
    assert!(allocation_budget(
        SystemMemory {
            total: 0,
            available: 0
        },
        0
    )
    .is_err());
    assert!(allocation_budget(
        SystemMemory {
            total: GIB,
            available: 2 * GIB
        },
        0
    )
    .is_err());
}

#[test]
fn reads_the_current_operating_system_memory() {
    let reading = MemoryBudget::default().refresh(0, true).unwrap();
    assert!(reading.total_bytes > 0);
    assert!(reading.available_bytes <= reading.total_bytes);
    println!(
        "system_total={} system_available={} reserve={} data_budget={}",
        reading.total_bytes,
        reading.available_bytes,
        reading.reserve_bytes,
        reading.data_budget_bytes
    );
}
