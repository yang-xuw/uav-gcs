use serde::{Serialize, Serializer};

fn decimal<S: Serializer>(value: &u64, serializer: S) -> std::result::Result<S::Ok, S::Error> {
    serializer.serialize_str(&value.to_string())
}
fn digest<S: Serializer>(value: &[u8; 32], serializer: S) -> std::result::Result<S::Ok, S::Error> {
    serializer.serialize_str(
        &value
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>(),
    )
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub file_name: String,
    pub target_id: u32,
    pub hardware_min: u32,
    pub hardware_max: u32,
    #[serde(serialize_with = "decimal")]
    pub firmware_version: u64,
    pub payload_size: u32,
    pub payload_crc32: u32,
    #[serde(serialize_with = "digest")]
    pub payload_sha256: [u8; 32],
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub state: u32,
    pub next_offset: u32,
    pub target_id: u32,
    pub hardware_revision: u32,
    pub bootloader_version: u32,
    pub flags: u32,
    pub payload_capacity: u32,
    pub maximum_chunk_size: u32,
    pub flash_write_alignment: u32,
    pub active_source: u32,
    pub boot_session_id: u32,
    pub transfer_id: u32,
    pub active_payload_size: u32,
    #[serde(serialize_with = "decimal")]
    pub active_firmware_version: u64,
    #[serde(serialize_with = "digest")]
    pub active_payload_sha256: [u8; 32],
    pub installed_payload_size: u32,
    #[serde(serialize_with = "decimal")]
    pub installed_firmware_version: u64,
    #[serde(serialize_with = "digest")]
    pub installed_payload_sha256: [u8; 32],
}

impl DeviceInfo {
    pub fn confirms(&self, package: &PackageInfo) -> bool {
        self.state == 6
            && self.next_offset == package.payload_size
            && self.flags & 1 != 0
            && self.target_id == package.target_id
            && self.transfer_id != 0
            && self.active_payload_size == package.payload_size
            && self.active_firmware_version == package.firmware_version
            && self.active_payload_sha256 == package.payload_sha256
            && self.installed_payload_size == package.payload_size
            && self.installed_firmware_version == package.firmware_version
            && self.installed_payload_sha256 == package.payload_sha256
    }
}
