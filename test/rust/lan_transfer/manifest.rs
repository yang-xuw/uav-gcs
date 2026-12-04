use super::*;

#[test]
fn source_preview_reports_file_size_and_available_timestamps() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("plan.txt");
    fs::write(&path, b"mission").unwrap();
    let description = describe(vec![path.clone(), folder.path().to_owned()]).unwrap();
    assert_eq!(description[0].path, path);
    assert_eq!(description[0].name, "plan.txt");
    assert_eq!(description[0].bytes, Some(7));
    assert!(description[0].modified_at_ms.is_some());
    assert!(description[1].directory);
    assert!(description[1].bytes.is_none());
}

#[test]
fn selected_folders_keep_their_root_nested_files_and_empty_directories() {
    let source = tempfile::tempdir().unwrap();
    let folder = source.path().join("Flight");
    fs::create_dir_all(folder.join("empty")).unwrap();
    fs::write(folder.join("data.bin"), [0, 1, 255]).unwrap();
    let selection = Selection::scan(vec![folder.clone()]).unwrap();

    assert_eq!(selection.manifest.total_bytes, 3);
    assert_eq!(selection.manifest.file_count, 1);
    assert_eq!(selection.manifest.roots, ["Flight"]);
    assert_eq!(selection.source_paths, [folder.canonicalize().unwrap()]);
    assert_eq!(selection.manifest.entries[0], Entry::directory("Flight"));
    assert_eq!(
        selection.manifest.entries[1],
        Entry::file("Flight/data.bin", 3)
    );
    assert_eq!(
        selection.manifest.entries[2],
        Entry::directory("Flight/empty")
    );
}

#[test]
fn manifest_rejects_escape_paths_device_names_and_conflicting_entries() {
    for path in [
        "../outside",
        "/root",
        "a/../outside",
        "C:/file",
        "a\\b",
        "A/COM1.txt",
        "x. ",
    ] {
        assert!(
            Manifest::validate(vec![Entry::file(path, 1)]).is_err(),
            "{path}"
        );
    }
    assert!(Manifest::validate(vec![Entry::file("missing/child", 1)]).is_err());
    assert!(
        Manifest::validate(vec![Entry::directory("Photos"), Entry::file("photos", 1)]).is_err()
    );
    assert!(
        Manifest::validate(vec![Entry::file("big", u64::MAX), Entry::file("small", 1)]).is_err()
    );
}

#[test]
fn similarly_named_selected_roots_are_sent_under_distinct_names() {
    let source = tempfile::tempdir().unwrap();
    fs::create_dir(source.path().join("first")).unwrap();
    fs::create_dir(source.path().join("second")).unwrap();
    let first = source.path().join("first/report.txt");
    let second = source.path().join("second/report.txt");
    fs::write(&first, b"a").unwrap();
    fs::write(&second, b"b").unwrap();
    let selection = Selection::scan(vec![first.clone(), second.clone()]).unwrap();
    assert_eq!(selection.manifest.roots, ["report.txt", "report (2).txt"]);
    assert_eq!(
        selection.source_paths,
        [
            first.canonicalize().unwrap(),
            second.canonicalize().unwrap()
        ]
    );
}

#[cfg(unix)]
#[test]
fn directory_symlinks_cannot_add_unselected_files() {
    let source = tempfile::tempdir().unwrap();
    let folder = source.path().join("Flight");
    fs::create_dir(&folder).unwrap();
    std::os::unix::fs::symlink(source.path(), folder.join("outside")).unwrap();
    assert!(Selection::scan(vec![folder]).is_err());
}
