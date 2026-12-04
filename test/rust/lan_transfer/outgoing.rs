use super::*;

#[test]
fn idle_timeout_tracks_receiver_progress_after_the_http_body_is_queued() {
    let start = Instant::now();
    let mut activity = UploadActivity::new(start, true);
    let length = 3 * 1024 * 1024 * 1024;
    let mut now = start;
    for received in [length / 4, length / 2, 3 * length / 4] {
        now += IDLE_TIMEOUT / 2;
        activity.observe(length, Some(received), now);
        let progress = activity.progress(length);
        assert_eq!(progress, TransferProgress::Transferring);
        assert_eq!(activity.timeout(progress, now + IDLE_TIMEOUT / 2), None);
    }

    now += IDLE_TIMEOUT;
    activity.observe(length, Some(3 * length / 4), now);
    assert_eq!(
        activity.timeout(activity.progress(length), now),
        Some("The upload stopped responding.")
    );
}

#[test]
fn complete_receive_and_legacy_uploads_allow_time_for_confirmation() {
    let start = Instant::now();
    let legacy: Decision = serde_json::from_str(r#"{"phase":"running","token":"token"}"#).unwrap();
    let length = 1024;
    for received in [Some(length), legacy.received_bytes] {
        let mut activity = UploadActivity::new(start, received.is_some());
        activity.observe(length, received, start);
        let progress = activity.progress(length);
        assert_eq!(progress, TransferProgress::Saving);
        assert_eq!(activity.timeout(progress, start + IDLE_TIMEOUT), None);
        assert_eq!(
            activity.timeout(progress, start + TRANSFER_TIMEOUT),
            Some("The receiver did not confirm saving the file in time.")
        );
    }
}
