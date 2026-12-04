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

fn grant(path: &Path) -> Vec<AuthorizedDirectory> {
    authorize_directories(vec![path.to_str().unwrap().into()], &[]).unwrap()
}

#[test]
fn allows_only_files_below_granted_directories() {
    let temp = TestDirectory::new();
    let allowed = temp.0.join("logs");
    let sibling = temp.0.join("logs-outside");
    fs::create_dir(&allowed).unwrap();
    fs::create_dir(&sibling).unwrap();
    let roots = grant(&allowed);

    let log = allowed.join("data.ulg");
    fs::write(&log, b"data").unwrap();
    let external = sibling.join("data.ulg");
    fs::write(&external, b"outside").unwrap();
    assert_eq!(
        resolve_path(&roots, &log, Access::Read).unwrap(),
        fs::canonicalize(&log).unwrap()
    );
    assert_eq!(
        resolve_path(&roots, &log, Access::Write).unwrap(),
        fs::canonicalize(&log).unwrap()
    );
    assert!(resolve_path(&roots, &external, Access::Read).is_err());
    assert!(resolve_path(
        &roots,
        &allowed.join("../logs-outside/data.ulg"),
        Access::Read
    )
    .is_err());
    assert!(resolve_path(&roots, &allowed, Access::Write).is_err());
    assert!(resolve_path(&roots, Path::new("data.ulg"), Access::Read).is_err());
    assert!(resolve_path(&[], &log, Access::Read).is_err());
}

#[test]
fn supports_new_outputs_with_existing_parents() {
    let temp = TestDirectory::new();
    let roots = grant(&temp.0);
    let target = temp.0.join("export.csv");
    assert_eq!(
        resolve_path(&roots, &target, Access::Write).unwrap(),
        fs::canonicalize(&temp.0).unwrap().join("export.csv")
    );
    assert!(resolve_path(&roots, &target, Access::Read).is_err());
    assert!(resolve_path(&roots, &temp.0.join("missing/export.csv"), Access::Write).is_err());
}

#[cfg(unix)]
#[test]
fn rejects_escaping_symlinks_and_writes_through_file_symlinks() {
    use std::os::unix::fs::symlink;

    let temp = TestDirectory::new();
    let allowed = temp.0.join("allowed");
    let outside = temp.0.join("outside");
    fs::create_dir(&allowed).unwrap();
    fs::create_dir(&outside).unwrap();
    let roots = grant(&allowed);
    fs::write(outside.join("secret"), b"outside").unwrap();
    fs::write(allowed.join("data"), b"data").unwrap();
    symlink(&outside, allowed.join("escape")).unwrap();
    symlink(outside.join("secret"), allowed.join("escape-file")).unwrap();
    symlink(allowed.join("data"), allowed.join("inside-file")).unwrap();
    symlink(outside.join("missing"), allowed.join("broken")).unwrap();

    assert!(resolve_path(&roots, &allowed.join("escape/secret"), Access::Read).is_err());
    assert!(resolve_path(&roots, &allowed.join("escape/new"), Access::Write).is_err());
    assert!(resolve_path(&roots, &allowed.join("escape-file"), Access::Read).is_err());
    assert!(resolve_path(&roots, &allowed.join("inside-file"), Access::Read).is_ok());
    assert!(resolve_path(&roots, &allowed.join("inside-file"), Access::Write).is_err());
    assert!(resolve_path(&roots, &allowed.join("broken"), Access::Write).is_err());
}

#[cfg(windows)]
#[test]
fn rejects_windows_device_names_and_alternate_data_streams() {
    let temp = TestDirectory::new();
    let roots = grant(&temp.0);
    for file in [
        "out.csv:secret",
        "NUL.csv",
        "COM².csv",
        "AUX.csv",
        "out.csv.",
    ] {
        assert!(
            resolve_path(&roots, &temp.0.join(file), Access::Write).is_err(),
            "{file}"
        );
    }
    let canonical = fs::canonicalize(&temp.0).unwrap().join("out.csv");
    assert_eq!(
        resolve_path(&roots, &canonical, Access::Write).unwrap(),
        canonical
    );
}
