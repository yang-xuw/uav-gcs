use super::metadata::{Info, Metadata};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

static CACHE_ROOT: OnceLock<PathBuf> = OnceLock::new();

pub(super) fn configure(root: PathBuf) {
    let _ = CACHE_ROOT.set(root);
}

pub(super) struct MetadataCache {
    root: Option<PathBuf>,
    entry: Option<(String, Arc<Metadata>)>,
}

impl Default for MetadataCache {
    fn default() -> Self {
        Self {
            root: CACHE_ROOT.get().cloned(),
            entry: None,
        }
    }
}

impl MetadataCache {
    #[cfg(test)]
    pub fn at(root: PathBuf) -> Self {
        Self {
            root: Some(root),
            entry: None,
        }
    }

    pub fn get(&mut self, info: &Info) -> Result<Option<Arc<Metadata>>, String> {
        let key = info.key();
        if let Some((cached_key, metadata)) = &self.entry {
            if *cached_key == key {
                metadata.matches(info)?;
                return Ok(Some(metadata.clone()));
            }
        }
        let Some(root) = &self.root else {
            return Ok(None);
        };
        let path = root.join(format!("{key}.json"));
        let mut bytes = Vec::new();
        let result = File::open(&path).and_then(|file| {
            file.take(info.json_bytes as u64 + 1)
                .read_to_end(&mut bytes)
        });
        if result.is_err() {
            return Ok(None);
        }
        let metadata = match Metadata::parse(&bytes, info) {
            Ok(metadata) => Arc::new(metadata),
            Err(error) => {
                log::warn!(
                    "Ignoring invalid parameter metadata cache {}: {error}",
                    path.display()
                );
                return Ok(None);
            }
        };
        self.entry = Some((key, metadata.clone()));
        Ok(Some(metadata))
    }

    pub fn insert(&mut self, info: &Info, bytes: &[u8]) -> Result<Arc<Metadata>, String> {
        let metadata = Arc::new(Metadata::parse(bytes, info)?);
        let key = info.key();
        if let Some(root) = &self.root {
            if let Err(error) = Self::write(root, &key, bytes) {
                log::warn!("Could not cache parameter metadata: {error}");
            }
        }
        self.entry = Some((key, metadata.clone()));
        Ok(metadata)
    }

    fn write(root: &std::path::Path, key: &str, bytes: &[u8]) -> std::io::Result<()> {
        fs::create_dir_all(root)?;
        let target = root.join(format!("{key}.json"));
        let temporary = root.join(format!(
            "{key}.{}.{}.tmp",
            std::process::id(),
            super::next_request_id()
        ));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        let result = (|| {
            file.write_all(bytes)?;
            file.flush()?;
            drop(file);
            match fs::rename(&temporary, &target) {
                Ok(()) => Ok(()),
                Err(_) if target.is_file() => {
                    fs::remove_file(&target)?;
                    fs::rename(&temporary, &target)
                }
                Err(error) => Err(error),
            }
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result
    }

    pub fn retained_bytes(&self) -> usize {
        self.entry
            .as_ref()
            .map(|(key, metadata)| key.capacity() + metadata.retained_bytes())
            .unwrap_or(0)
    }
}
