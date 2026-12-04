//! Identity slots for UAV GCS processes on one computer. The first process keeps the default
//! device ID, records and reception setting. Each additional process holds its own slot with an
//! equally persistent identity, so two copies can talk to each other and never write the same
//! records.
use std::fs::{self, File, OpenOptions, TryLockError};
use std::path::{Path, PathBuf};

const MAX_INSTANCES: u32 = 16;
const INSTANCES_DIR: &str = "instances";

pub(crate) struct Instance {
    /// 1 for the first process on this computer.
    number: u32,
    /// Held for the life of the process; the operating system releases it even after a crash.
    _lock: Option<File>,
}

impl Instance {
    /// The default slot, used when locking is unavailable, as before slots existed.
    pub(super) fn first() -> Self {
        Self {
            number: 1,
            _lock: None,
        }
    }

    /// Claims the lowest free slot under `config`, or returns `None` when every slot is in use.
    pub(super) fn claim(config: &Path) -> Option<Self> {
        if let Err(error) = fs::create_dir_all(config) {
            log::warn!("Could not prepare LAN transfer instance locks: {error}");
            return Some(Self::first());
        }
        for number in 1..=MAX_INSTANCES {
            let path = config.join(format!("lan-transfer-{number}.lock"));
            let file = match OpenOptions::new()
                .create(true)
                .truncate(false)
                .write(true)
                .open(&path)
            {
                Ok(file) => file,
                Err(error) => {
                    log::warn!("Could not open {}: {error}", path.display());
                    return Some(Self::first());
                }
            };
            match file.try_lock() {
                Ok(()) => {
                    return Some(Self {
                        number,
                        _lock: Some(file),
                    })
                }
                Err(TryLockError::WouldBlock) => continue,
                Err(TryLockError::Error(error)) => {
                    log::warn!("Could not lock {}: {error}", path.display());
                    return Some(Self::first());
                }
            }
        }
        None
    }

    pub(super) fn number(&self) -> u32 {
        self.number
    }

    /// A configuration file name for this slot; the first process keeps the original name.
    pub(super) fn file_name(&self, base: &str) -> String {
        if self.number == 1 {
            base.to_owned()
        } else {
            format!("{base}-{}", self.number)
        }
    }

    /// This slot's contacts and history inside the shared `lan` folder: the folder itself for the
    /// first process, `instances/N` for another.
    pub(super) fn records_dir(&self, lan: &Path) -> PathBuf {
        if self.number == 1 {
            lan.to_path_buf()
        } else {
            lan.join(INSTANCES_DIR).join(self.number.to_string())
        }
    }

    /// The name other computers see, numbered so two processes on one host can be told apart.
    pub(super) fn device_name(&self, host: &str) -> String {
        if self.number == 1 {
            host.to_owned()
        } else {
            format!("{host} ({})", self.number)
        }
    }
}

#[cfg(test)]
#[path = "../../../test/rust/lan_transfer/instance.rs"]
mod tests;
