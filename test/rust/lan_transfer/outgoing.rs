use super::*;
use std::io::Write;

async fn drain(
    file: &std::path::Path,
    length: u64,
) -> (Vec<u8>, Vec<io::Result<Frame<Bytes>>>, u64) {
    let queued = Arc::new(AtomicU64::new(0));
    let stream = HashedFile::new(
        tokio::fs::File::open(file).await.unwrap(),
        length,
        queued.clone(),
    )
    .await
    .unwrap()
    .stream();
    let mut data = Vec::new();
    let mut ends = Vec::new();
    let frames: Vec<_> = stream.collect().await;
    for frame in frames {
        match frame {
            Ok(frame) if frame.is_data() => data.extend_from_slice(&frame.into_data().unwrap()),
            other => ends.push(other),
        }
    }
    (data, ends, queued.load(Ordering::Relaxed))
}

#[tokio::test]
async fn hashed_file_streams_once_and_ends_with_its_digest() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("data.bin");
    let content: Vec<u8> = (0..BODY_CHUNK * 2 + 123).map(|i| i as u8).collect();
    std::fs::write(&path, &content).unwrap();

    let (data, ends, queued) = drain(&path, content.len() as u64).await;
    assert_eq!(data, content);
    assert_eq!(queued, content.len() as u64);
    let [Ok(trailer)] = &ends[..] else {
        panic!("expected only a trailer after the data");
    };
    let digest = trailer.trailers_ref().unwrap().get(DIGEST_HEADER).unwrap();
    assert_eq!(digest, &format!("{:x}", Sha256::digest(&content)));
}

#[tokio::test]
async fn hashed_file_withholds_the_digest_when_the_file_changes() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("data.bin");
    std::fs::write(&path, vec![7; BODY_CHUNK * 2]).unwrap();
    let length = (BODY_CHUNK * 2) as u64;

    // Shorter than the size that was offered.
    let (_, ends, _) = drain(&path, length + 1).await;
    let [Err(error)] = &ends[..] else {
        panic!("expected the upload to fail");
    };
    assert_eq!(error.to_string(), FILE_CHANGED);

    // Rewritten in place while it was read: same length, new modification time.
    let queued = Arc::new(AtomicU64::new(0));
    let mut stream = HashedFile::new(tokio::fs::File::open(&path).await.unwrap(), length, queued)
        .await
        .unwrap()
        .stream()
        .boxed();
    assert!(stream.next().await.unwrap().unwrap().is_data());
    let mut file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
    file.write_all(&[8; 16]).unwrap();
    file.set_modified(SystemTime::now() + Duration::from_secs(60))
        .unwrap();
    drop(file);
    assert!(stream.next().await.unwrap().unwrap().is_data());
    let error = stream.next().await.unwrap().unwrap_err();
    assert_eq!(error.to_string(), FILE_CHANGED);
    assert!(stream.next().await.is_none());
}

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
