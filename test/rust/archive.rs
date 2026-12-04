use super::*;

struct TestDirectory(PathBuf);
impl TestDirectory {
    fn new() -> Self {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("uav-gcs-archive-{}-{stamp}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn writes_unicode_chunks_and_atomically_replaces_existing_archive() {
    let directory = TestDirectory::new();
    let path = directory.0.join("flight.ugs");
    std::fs::write(&path, "previous archive").unwrap();
    let writes = DocumentWrites::default();
    let id = writes.begin(path.clone(), WriteKind::Archive).unwrap();
    writes
        .append(id, "{\"name\":\"飞行✈️\",\"samples\":[")
        .unwrap();
    writes.append(id, "1,2,3]}").unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "previous archive");
    let result = writes.take(id).unwrap().finish().unwrap();
    let value: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(value["samples"], serde_json::json!([1, 2, 3]));
    assert_eq!(result.bytes_written, std::fs::metadata(path).unwrap().len());
    assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn failed_json_and_cancelled_saves_preserve_the_destination_and_remove_temporaries() {
    let directory = TestDirectory::new();
    let path = directory.0.join("flight.ugs");
    std::fs::write(&path, "previous").unwrap();
    let writes = DocumentWrites::default();
    let id = writes.begin(path.clone(), WriteKind::Archive).unwrap();
    writes.append(id, "{\"truncated\":").unwrap();
    assert!(writes.take(id).unwrap().finish().is_err());
    let id = writes.begin(path.clone(), WriteKind::Archive).unwrap();
    writes.append(id, "{}").unwrap();
    drop(writes.take(id).unwrap());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "previous");
    assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn enforces_write_limits_and_rejects_trailing_json() {
    let directory = TestDirectory::new();
    let writes = DocumentWrites::default();
    let id = writes
        .begin(directory.0.join("flight.ugs"), WriteKind::Archive)
        .unwrap();
    assert!(writes.append(id, &" ".repeat(MAX_CHUNK_BYTES + 1)).is_err());
    assert!(writes.take(id).is_err());
    let id = writes
        .begin(directory.0.join("flight.ugs"), WriteKind::Archive)
        .unwrap();
    writes.append(id, "{}{}").unwrap();
    assert!(writes.take(id).unwrap().finish().is_err());
    let mut pending =
        PendingDocument::begin(directory.0.join("flight.ugs"), 1, WriteKind::Archive).unwrap();
    pending.bytes = MAX_SESSION_ARCHIVE_BYTES;
    assert!(pending.append("x").is_err());
}

#[test]
#[ignore = "writes and reads a full 500 MiB archive"]
fn round_trips_the_full_archive_byte_limit() {
    use tauri::ipc::{InvokeResponseBody, IpcResponse};

    let directory = TestDirectory::new();
    let path = directory.0.join("large.ugs");
    let mut pending = PendingDocument::begin(path.clone(), 1, WriteKind::Archive).unwrap();
    pending.append("{}").unwrap();
    let padding = " ".repeat(MAX_CHUNK_BYTES);
    while pending.bytes < MAX_SESSION_ARCHIVE_BYTES {
        let size = (MAX_SESSION_ARCHIVE_BYTES - pending.bytes).min(MAX_CHUNK_BYTES as u64);
        pending.append(&padding[..size as usize]).unwrap();
    }
    assert_eq!(pending.finish().unwrap().bytes_written, 500 * 1024 * 1024);

    let load = || {
        tauri::async_runtime::block_on(crate::documents::load_session_archive(
            path.to_string_lossy().into_owned(),
        ))
    };
    let InvokeResponseBody::Raw(bytes) = load().unwrap().body().unwrap() else {
        panic!("expected binary archive response");
    };
    assert_eq!(bytes.len() as u64, MAX_SESSION_ARCHIVE_BYTES);
    assert_eq!(&bytes[..2], b"{}");
    drop(bytes);
    OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b" ")
        .unwrap();
    assert!(matches!(load(), Err(error) if error.contains("too large")));
}

#[test]
fn commits_non_json_message_exports_only_after_completion() {
    let directory = TestDirectory::new();
    let path = directory.0.join("messages.csv");
    std::fs::write(&path, "old").unwrap();
    let writes = DocumentWrites::default();
    let id = writes.begin(path.clone(), WriteKind::Text).unwrap();
    writes.append(id, "message,value\r\n").unwrap();
    drop(writes.take(id).unwrap());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "old");
    let id = writes.begin(path.clone(), WriteKind::Text).unwrap();
    writes.append(id, "message,value\r\n").unwrap();
    writes.append(id, "高度,0\r\n").unwrap();
    writes.take(id).unwrap().finish().unwrap();
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        "message,value\r\n高度,0\r\n"
    );
    assert_eq!(std::fs::read_dir(directory.0.as_path()).unwrap().count(), 1);
}
