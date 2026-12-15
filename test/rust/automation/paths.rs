use super::*;

struct TestDirectory(PathBuf);

impl TestDirectory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "uav-gcs-mcp-{}",
            super::super::random_hex::<16>().unwrap()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn resolves_absolute_files_in_any_directory() {
    let temp = TestDirectory::new();
    let logs = temp.0.join("logs");
    let other = temp.0.join("other");
    fs::create_dir(&logs).unwrap();
    fs::create_dir(&other).unwrap();
    let log = logs.join("data.ulg");
    fs::write(&log, b"data").unwrap();
    fs::write(other.join("data.ulg"), b"other").unwrap();

    assert_eq!(
        resolve_path(&log, Access::Read).unwrap(),
        fs::canonicalize(&log).unwrap()
    );
    assert_eq!(
        resolve_path(&log, Access::Write).unwrap(),
        fs::canonicalize(&log).unwrap()
    );
    assert_eq!(
        resolve_path(&logs.join("../other/data.ulg"), Access::Read).unwrap(),
        fs::canonicalize(other.join("data.ulg")).unwrap()
    );
    assert!(resolve_path(&logs, Access::Read).is_err());
    assert!(resolve_path(&logs, Access::Write).is_err());
    assert!(resolve_path(Path::new("data.ulg"), Access::Read).is_err());
}

#[test]
fn supports_new_outputs_with_existing_parents() {
    let temp = TestDirectory::new();
    let target = temp.0.join("export.csv");
    assert_eq!(
        resolve_path(&target, Access::Write).unwrap(),
        fs::canonicalize(&temp.0).unwrap().join("export.csv")
    );
    assert!(resolve_path(&target, Access::Read).is_err());
    assert!(resolve_path(&temp.0.join("missing/export.csv"), Access::Write).is_err());
}

#[cfg(unix)]
#[test]
fn reads_through_symlinks_but_never_writes_through_them() {
    use std::os::unix::fs::symlink;

    let temp = TestDirectory::new();
    fs::write(temp.0.join("data"), b"data").unwrap();
    symlink(temp.0.join("data"), temp.0.join("link")).unwrap();
    symlink(temp.0.join("missing"), temp.0.join("broken")).unwrap();

    assert_eq!(
        resolve_path(&temp.0.join("link"), Access::Read).unwrap(),
        fs::canonicalize(temp.0.join("data")).unwrap()
    );
    assert!(resolve_path(&temp.0.join("link"), Access::Write).is_err());
    assert!(resolve_path(&temp.0.join("broken"), Access::Write).is_err());
}

#[cfg(windows)]
#[test]
fn rejects_windows_device_names_and_alternate_data_streams() {
    let temp = TestDirectory::new();
    for file in [
        "out.csv:secret",
        "NUL.csv",
        "COM².csv",
        "AUX.csv",
        "out.csv.",
    ] {
        assert!(
            resolve_path(&temp.0.join(file), Access::Write).is_err(),
            "{file}"
        );
    }
    let canonical = fs::canonicalize(&temp.0).unwrap().join("out.csv");
    assert_eq!(resolve_path(&canonical, Access::Write).unwrap(), canonical);
}
