use super::*;

#[test]
fn concurrent_processes_receive_separate_slots_and_reuse_released_ones() {
    let config = tempfile::tempdir().unwrap();
    let first = Instance::claim(config.path()).unwrap();
    let second = Instance::claim(config.path()).unwrap();
    assert_eq!((first.number(), second.number()), (1, 2));
    assert_eq!(first.file_name("lan-transfer-id"), "lan-transfer-id");
    assert_eq!(second.file_name("lan-transfer-id"), "lan-transfer-id-2");
    let lan = Path::new("lan");
    assert_eq!(first.records_dir(lan), lan);
    assert_eq!(second.records_dir(lan), lan.join("instances").join("2"));
    assert_eq!(first.device_name("FIELD-PC"), "FIELD-PC");
    assert_eq!(second.device_name("FIELD-PC"), "FIELD-PC (2)");

    // A restarted first process takes its original identity back while the second keeps running.
    drop(first);
    let restarted = Instance::claim(config.path()).unwrap();
    assert_eq!(restarted.number(), 1);
    let third = Instance::claim(config.path()).unwrap();
    assert_eq!(third.number(), 3);
}

#[test]
fn every_slot_in_use_yields_no_instance() {
    let config = tempfile::tempdir().unwrap();
    let held = (0..MAX_INSTANCES)
        .map(|_| Instance::claim(config.path()).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(held.last().unwrap().number(), MAX_INSTANCES);
    assert!(Instance::claim(config.path()).is_none());
}
