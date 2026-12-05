use super::*;

fn wait_for_blocked_producer(pool: &EventDelivery) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while pool.waits.load(Ordering::Relaxed) == 0 {
        assert!(
            Instant::now() < deadline,
            "producer did not wait for credits"
        );
        std::thread::yield_now();
    }
}

#[test]
fn acknowledgements_release_credits_and_rejection_stops_only_its_worker() {
    let pool = Arc::new(EventDelivery::default());
    let a = pool.open(1);
    let b = pool.open(2);
    let id = a.next_id();
    a.reserve(id, 1024).unwrap();
    let other = b.next_id();
    b.reserve(other, 2048).unwrap();
    assert_eq!(pool.stats(None).unwrap().in_flight_bytes, 3072);
    pool.acknowledge(vec![EventAcknowledgement {
        delivery_id: id,
        error: Some("cache full".into()),
    }]);
    assert!(a.stopped());
    assert_eq!(a.failure().as_deref(), Some("cache full"));
    assert!(!b.stopped());
    assert_eq!(pool.stats(None).unwrap().in_flight_bytes, 2048);
    b.release(other);
    assert_eq!(pool.stats(None).unwrap().in_flight_events, 0);
}

#[test]
fn cancellation_wakes_a_producer_waiting_for_frontend_credits() {
    let pool = Arc::new(EventDelivery::default());
    let flow = pool.open(1);
    flow.reserve(flow.next_id(), MAX_WORKER_FLIGHT_BYTES)
        .unwrap();
    let waiter = flow.clone();
    let worker = std::thread::spawn(move || waiter.reserve(waiter.next_id(), 1));
    wait_for_blocked_producer(&pool);
    flow.stop();
    assert!(worker.join().unwrap().is_err());
}

#[test]
fn acknowledgement_resumes_a_blocked_producer_without_losing_data() {
    let pool = Arc::new(EventDelivery::default());
    let flow = pool.open(1);
    let first = flow.next_id();
    flow.reserve(first, MAX_WORKER_FLIGHT_BYTES).unwrap();
    let waiter = flow.clone();
    let second = flow.next_id();
    let worker = std::thread::spawn(move || waiter.reserve(second, 1024));
    wait_for_blocked_producer(&pool);
    assert_eq!(pool.stats(None).unwrap().in_flight_events, 1);
    flow.release(first);
    worker.join().unwrap().unwrap();
    assert_eq!(pool.stats(None).unwrap().in_flight_bytes, 1024);
    assert!(!flow.stopped());
    flow.release(second);
    assert_eq!(pool.stats(None).unwrap().in_flight_events, 0);
}

#[test]
fn parser_memory_is_globally_bounded_and_released_on_drop() {
    use crate::session::memory::SystemMemory;
    const MIB: usize = 1024 * 1024;
    let pool = Arc::new(EventDelivery::default());
    pool.ledger.lock().unwrap().memory = MemoryBudget::new(|| SystemMemory {
        total: 16 * 1024 * MIB as u64,
        available: 3 * 1024 * MIB as u64,
    });
    pool.stats(Some(256 * MIB)).unwrap();
    let a = pool.open(1);
    let b = pool.open(2);
    a.observe_parser_bytes(512 * MIB).unwrap();
    b.observe_parser_bytes(128 * MIB).unwrap();
    let c = pool.open(3);
    assert!(c.observe_parser_bytes(64 * MIB).is_err());
    drop(a);
    assert_eq!(pool.stats(None).unwrap().parser_bytes, 128 * MIB);
    b.observe_parser_bytes(800 * MIB).unwrap();
    let d = pool.open(4);
    assert!(d.observe_parser_bytes(32 * MIB).is_err());
}

#[test]
fn an_invalid_memory_reading_stops_the_worker_with_a_visible_failure() {
    let pool = Arc::new(EventDelivery::default());
    pool.ledger.lock().unwrap().memory =
        MemoryBudget::new(|| crate::session::memory::SystemMemory {
            total: 0,
            available: 0,
        });
    let flow = pool.open(1);
    assert!(flow.observe_parser_bytes(1).is_err());
    assert!(flow.stopped());
    assert!(flow.failure().unwrap().contains("system memory"));
}

#[test]
fn a_new_subscriber_releases_credits_and_wakes_blocked_producers() {
    let pool = Arc::new(EventDelivery::default());
    let flow = pool.open(1);
    flow.reserve(flow.next_id(), MAX_WORKER_FLIGHT_BYTES)
        .unwrap();
    let waiter = flow.clone();
    let worker = std::thread::spawn(move || waiter.reserve(waiter.next_id(), 1024));
    wait_for_blocked_producer(&pool);
    // The replaced page will never acknowledge what it was sent.
    pool.forget_in_flight();
    assert!(worker.join().unwrap().is_ok());
    let stats = pool.stats(None).unwrap();
    assert_eq!((stats.in_flight_events, stats.in_flight_bytes), (1, 1024));
}
