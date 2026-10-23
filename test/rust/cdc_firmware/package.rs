use super::*;
use crate::cdc_firmware::test_support::{self, fix_header_crc, info_payload};
use crate::cdc_firmware::wire::{encode, GET_INFO};

#[test]
fn package_validation_preserves_all_header_bytes_padding_and_tail() {
    let original = test_support::package(&[0, 0, 0, 0, 0x08, 0xff, 0x37]);
    let mut header = original.header;
    header[100] = 0x71;
    fix_header_crc(&mut header);
    let parsed = Package::from_parts(header, original.body.clone(), "image.pkg".into()).unwrap();
    assert_eq!(parsed.header, header);
    assert_eq!(parsed.body, original.body);
    assert_eq!(parsed.info.payload_size, 7);
}

#[test]
fn rejects_corrupted_or_inconsistent_package_components() {
    for field in [0, 4, 6, 16, 32, 36, 48, 508] {
        let package = test_support::package(b"firmware");
        let mut header = package.header;
        header[field] ^= 0xff;
        if field != 508 {
            fix_header_crc(&mut header);
        }
        assert!(
            Package::from_parts(header, package.body, "bad.pkg".into()).is_err(),
            "field {field}"
        );
    }
    let package = test_support::package(b"firmware");
    assert!(Package::from_parts(package.header, b"firmwarE".to_vec(), "bad.pkg".into()).is_err());
    assert!(
        Package::from_parts(package.header, b"firmware extra".to_vec(), "bad.pkg".into()).is_err()
    );
}

#[test]
fn target_hardware_capacity_and_downgrade_are_checked_before_begin() {
    let package = test_support::package(b"firmware");
    let payload = info_payload(&package, 0, 0, 0);
    let (mut client, _, _) = test_support::client(move |request, _| {
        Ok(encode(GET_INFO | 0x80, u32_at(request, 8), 0, &payload).unwrap())
    });
    let device = client.get_info(&AtomicBool::new(false)).unwrap();
    assert!(package.check_device(&device).is_ok());
    for field in 0..5 {
        let mut mismatch = device.clone();
        match field {
            0 => mismatch.target_id = 999,
            1 => mismatch.hardware_revision = 2,
            2 => mismatch.payload_capacity = 1,
            3 => {
                mismatch.flags = 1;
                mismatch.installed_firmware_version = 43;
            }
            _ => mismatch.maximum_chunk_size = 0,
        }
        assert!(package.check_device(&mismatch).is_err());
    }
    let mut same_version = device;
    same_version.flags = 1;
    same_version.installed_firmware_version = 42;
    assert!(package.check_device(&same_version).is_ok());
}

#[test]
fn firmware_versions_are_serialized_without_javascript_precision_loss() {
    let mut package = test_support::package(b"firmware");
    package.info.firmware_version = u64::MAX;
    assert_eq!(
        serde_json::to_value(package.info).unwrap()["firmwareVersion"],
        u64::MAX.to_string()
    );
}
