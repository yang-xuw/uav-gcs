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
    let writes = ArchiveWrites::default();
    let id = writes.begin(path.clone()).unwrap();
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
    let writes = ArchiveWrites::default();
    let id = writes.begin(path.clone()).unwrap();
    writes.append(id, "{\"truncated\":").unwrap();
    assert!(writes.take(id).unwrap().finish().is_err());
    let id = writes.begin(path.clone()).unwrap();
    writes.append(id, "{}").unwrap();
    drop(writes.take(id).unwrap());
    assert_eq!(std::fs::read_to_string(path).unwrap(), "previous");
    assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn enforces_write_limits_and_rejects_trailing_json() {
    let directory = TestDirectory::new();
    let writes = ArchiveWrites::default();
    let id = writes.begin(directory.0.join("flight.ugs")).unwrap();
    assert!(writes.append(id, &" ".repeat(MAX_CHUNK_BYTES + 1)).is_err());
    assert!(writes.take(id).is_err());
    let id = writes.begin(directory.0.join("flight.ugs")).unwrap();
    writes.append(id, "{}{}").unwrap();
    assert!(writes.take(id).unwrap().finish().is_err());
    let mut pending = PendingArchive::begin(directory.0.join("flight.ugs"), 1).unwrap();
    pending.bytes = MAX_SESSION_ARCHIVE_BYTES;
    assert!(pending.append("x").is_err());
}
