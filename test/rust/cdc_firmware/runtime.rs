use super::*;

#[test]
fn firmware_tasks_are_exclusive_and_new_tasks_do_not_inherit_cancellation() {
    let shared = Shared::default();
    let auto = Selection::capture(None, None).unwrap();
    let first = shared
        .claim(Action::Update, &auto, Some("first".into()))
        .unwrap();
    assert!(shared.claim(Action::Inspect, &auto, None).is_err());
    first.store(true, Ordering::SeqCst);
    let first_revision = shared.snapshot().revision;
    shared.inner.lock().unwrap().snapshot.running = false;
    let fixed = Selection::capture(Some("COM2".into()), None).unwrap();
    let second = shared
        .claim(Action::Inspect, &fixed, Some("second".into()))
        .unwrap();
    assert!(!second.load(Ordering::SeqCst));
    assert!(shared.snapshot().revision > first_revision);
    assert_eq!(shared.snapshot().port_name.as_deref(), Some("COM2"));
    assert!(shared.request_cancel(Some("first")).is_none());
    assert!(!second.load(Ordering::SeqCst));
    assert!(
        shared
            .request_cancel(Some("second"))
            .unwrap()
            .cancel_requested
    );
    assert!(second.load(Ordering::SeqCst));
}
