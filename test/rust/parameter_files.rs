use super::*;
use std::fs;

const PROFILE: &str =
    r#"{"format":"uav-gcs-parameter-diff","version":1,"protocol":"hammer","parameters":[]}"#;

struct Directory(std::path::PathBuf);
impl Directory {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("parameter-profiles-{}-{id}", std::process::id()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn round_trips_and_replaces_a_profile_file() {
    let directory = Directory::new();
    let path = directory.0.join("飞控参数.json");
    write_profile(&path, PROFILE).unwrap();
    assert_eq!(read_profile(&path).unwrap(), PROFILE);
    let updated = PROFILE.replace("[]", r#"[{"name":"label","value":"文本\n default=\"x\""}]"#);
    write_profile(&path, &updated).unwrap();
    assert_eq!(read_profile(&path).unwrap(), updated);
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn round_trips_full_profiles_without_changing_values() {
    let directory = Directory::new();
    let path = directory.0.join("all.json");
    let full = PROFILE
        .replace("uav-gcs-parameter-diff", "uav-gcs-parameters")
        .replace(
            "[]",
            r#"[{"name":"serial","type":"uint64","value":"18446744073709551615"}]"#,
        );
    write_profile(&path, &full).unwrap();
    assert_eq!(read_profile(&path).unwrap(), full);
}

#[test]
fn rejects_invalid_or_oversized_content_without_replacing_existing_file() {
    let directory = Directory::new();
    let path = directory.0.join("profile.json");
    fs::write(&path, PROFILE).unwrap();
    for invalid in ["{", "{}", "[]", "null", &PROFILE.replace(":1", ":2")] {
        assert!(write_profile(&path, invalid).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), PROFILE);
    }
    let huge = " ".repeat(MAX_PROFILE_BYTES as usize + 1);
    assert!(write_profile(&path, &huge).is_err());
    assert_eq!(read_profile(&path).unwrap(), PROFILE);
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 1);
}

#[test]
fn rejects_missing_directories_invalid_utf8_and_large_files() {
    let directory = Directory::new();
    assert!(read_profile(&directory.0).is_err());
    let path = directory.0.join("profile.json");
    assert!(read_profile(&path).is_err());
    fs::write(&path, [0xff]).unwrap();
    assert!(read_profile(&path).is_err());
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_PROFILE_BYTES + 1)
        .unwrap();
    assert!(read_profile(&path).unwrap_err().contains("4 MiB"));
    assert!(write_profile(&directory.0, PROFILE).is_err());
    assert_eq!(fs::read_dir(&directory.0).unwrap().count(), 1);
}
