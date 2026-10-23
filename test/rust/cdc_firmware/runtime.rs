use super::*;

#[test]
fn firmware_tasks_are_exclusive_and_new_tasks_do_not_inherit_cancellation() {
    let shared = Shared::default();
    let first = shared.claim(Action::Update, None).unwrap();
    assert!(shared.claim(Action::Inspect, None).is_err());
    first.store(true, Ordering::SeqCst);
    let first_revision = shared.snapshot().revision;
    shared.inner.lock().unwrap().snapshot.running = false;
    let second = shared.claim(Action::Inspect, Some("COM2".into())).unwrap();
    assert!(!second.load(Ordering::SeqCst));
    assert!(shared.snapshot().revision > first_revision);
    assert_eq!(shared.snapshot().port_name.as_deref(), Some("COM2"));
}
