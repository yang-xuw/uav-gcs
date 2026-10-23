use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use sha2::{Digest, Sha256};

use super::types::{DeviceInfo, PackageInfo};
use super::{Error, Result};

pub const HEADER_SIZE: usize = 512;

pub struct Package {
    pub header: [u8; HEADER_SIZE],
    pub body: Vec<u8>,
    pub info: PackageInfo,
}

pub(super) fn u32_at(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}
pub(super) fn u64_at(bytes: &[u8], offset: usize) -> u64 {
    u64::from_le_bytes(bytes[offset..offset + 8].try_into().unwrap())
}

fn header_info(header: &[u8; HEADER_SIZE], file_name: String) -> Result<PackageInfo> {
    if &header[..4] != b"FWPK"
        || u16::from_le_bytes(header[4..6].try_into().unwrap()) != 1
        || u16::from_le_bytes(header[6..8].try_into().unwrap()) != 512
    {
        return Err(Error::Invalid(
            "Expected an FWPK v1 .pkg file with a 512-byte header".into(),
        ));
    }
    if crc32fast::hash(&header[..508]) != u32_at(header, 508) {
        return Err(Error::Invalid("Package header CRC32 does not match".into()));
    }
    let info = PackageInfo {
        file_name,
        target_id: u32_at(header, 12),
        hardware_min: u32_at(header, 16),
        hardware_max: u32_at(header, 20),
        firmware_version: u64_at(header, 24),
        payload_size: u32_at(header, 32),
        payload_crc32: u32_at(header, 36),
        payload_sha256: header[48..80].try_into().unwrap(),
    };
    if info.hardware_min > info.hardware_max || info.payload_size == 0 {
        return Err(Error::Invalid(
            "Package has an invalid hardware range or an empty body".into(),
        ));
    }
    Ok(info)
}

impl Package {
    pub fn load(path: &Path, cancel: &AtomicBool) -> Result<Self> {
        let mut file = File::open(path)?;
        let mut header = [0; HEADER_SIZE];
        file.read_exact(&mut header)?;
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let info = header_info(&header, name)?;
        if file.metadata()?.len() != HEADER_SIZE as u64 + info.payload_size as u64 {
            return Err(Error::Invalid(
                "Package body length does not match its header".into(),
            ));
        }
        let mut body = Vec::new();
        body.try_reserve_exact(info.payload_size as usize)
            .map_err(|error| Error::Invalid(format!("Cannot allocate package buffer: {error}")))?;
        let mut chunk = [0; 64 * 1024];
        while body.len() < info.payload_size as usize {
            if cancel.load(Ordering::SeqCst) {
                return Err(Error::Cancelled);
            }
            let remaining = (info.payload_size as usize - body.len()).min(chunk.len());
            file.read_exact(&mut chunk[..remaining])?;
            body.extend_from_slice(&chunk[..remaining]);
        }
        if file.read(&mut chunk[..1])? != 0 {
            return Err(Error::Invalid(
                "Package changed while it was being read".into(),
            ));
        }
        Self::from_parts(header, body, info.file_name)
    }

    pub(super) fn from_parts(
        header: [u8; HEADER_SIZE],
        body: Vec<u8>,
        file_name: String,
    ) -> Result<Self> {
        let info = header_info(&header, file_name)?;
        if body.len() != info.payload_size as usize {
            return Err(Error::Invalid(
                "Package body length does not match its header".into(),
            ));
        }
        if crc32fast::hash(&body) != info.payload_crc32 {
            return Err(Error::Invalid("Package body CRC32 does not match".into()));
        }
        let sha: [u8; 32] = Sha256::digest(&body).into();
        if sha != info.payload_sha256 {
            return Err(Error::Invalid("Package body SHA-256 does not match".into()));
        }
        Ok(Self { header, body, info })
    }

    pub fn check_device(&self, info: &DeviceInfo) -> Result<()> {
        let package = &self.info;
        if package.target_id != info.target_id {
            return Err(Error::Invalid(format!(
                "Package target {} does not match device target {}",
                package.target_id, info.target_id
            )));
        }
        if !(package.hardware_min..=package.hardware_max).contains(&info.hardware_revision) {
            return Err(Error::Invalid(format!(
                "Hardware revision {} is outside the package range {}–{}",
                info.hardware_revision, package.hardware_min, package.hardware_max
            )));
        }
        if package.payload_size > info.payload_capacity {
            return Err(Error::Invalid(format!(
                "Package body exceeds device capacity ({} > {} bytes)",
                package.payload_size, info.payload_capacity
            )));
        }
        if info.maximum_chunk_size == 0 {
            return Err(Error::Invalid(
                "Device reported a zero DATA chunk size".into(),
            ));
        }
        if info.flags & 1 != 0 && package.firmware_version < info.installed_firmware_version {
            return Err(Error::Invalid(format!(
                "Firmware downgrade is not allowed ({} < {})",
                package.firmware_version, info.installed_firmware_version
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/package.rs"]
mod tests;
