use super::*;

fn wait_for_blocked_producer(pool: &EventDelivery) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while pool.stats().waits == 0 {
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
    assert_eq!(pool.stats().in_flight_bytes, 3072);
    pool.acknowledge(vec![EventAcknowledgement {
        delivery_id: id,
        error: Some("cache full".into()),
    }]);
    assert!(a.stopped());
    assert_eq!(a.failure().as_deref(), Some("cache full"));
    assert!(!b.stopped());
    assert_eq!(pool.stats().in_flight_bytes, 2048);
    b.release(other);
    assert_eq!(pool.stats().in_flight_events, 0);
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
    assert_eq!(pool.stats().in_flight_events, 1);
    flow.release(first);
    worker.join().unwrap().unwrap();
    assert_eq!(pool.stats().in_flight_bytes, 1024);
    assert!(!flow.stopped());
    flow.release(second);
    assert_eq!(pool.stats().in_flight_events, 0);
}

#[test]
fn parser_memory_is_globally_bounded_and_released_on_drop() {
    let pool = Arc::new(EventDelivery::default());
    let a = pool.open(1);
    let b = pool.open(2);
    a.observe_parser_bytes(MAX_WORKER_PARSER_BYTES).unwrap();
    b.observe_parser_bytes(MAX_WORKER_PARSER_BYTES).unwrap();
    let c = pool.open(3);
    assert!(c.observe_parser_bytes(1).is_err());
    drop(a);
    assert_eq!(pool.stats().parser_bytes, MAX_WORKER_PARSER_BYTES);
    assert!(b.observe_parser_bytes(MAX_WORKER_PARSER_BYTES + 1).is_err());
}
