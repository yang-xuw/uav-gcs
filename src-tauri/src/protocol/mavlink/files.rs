//! Local paths and temporary-file lifecycle for downloads.
use super::*;

impl MavlinkAdapter {
    pub(super) fn prepare_download_file(&mut self, log_id: u32, size: u64) -> Result<(), String> {
        let root = self
            .download_root
            .as_ref()
            .ok_or_else(|| "Download directory is not configured".to_string())?;
        let root = root.join(self.remote_log_directory());

        std::fs::create_dir_all(&root)
            .map_err(|e| format!("Failed to create download dir {:?}: {}", root, e))?;

        let final_path = unique_named_remote_log_path(&root, &self.remote_log_file_name(log_id));
        let temp_path = final_path.with_extension(format!(
            "{}.download",
            final_path
                .extension()
                .and_then(|ext| ext.to_str())
                .unwrap_or("log")
        ));

        let file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("Failed to create temp download {:?}: {}", temp_path, e))?;
        self.download.file = Some(file);
        self.download.final_path = Some(final_path);
        self.download.temp_path = Some(temp_path);
        self.download
            .file
            .as_ref()
            .unwrap()
            .set_len(size)
            .map_err(|e| format!("Failed to allocate temp download: {e}"))?;

        Ok(())
    }
    pub(super) fn finalize_download_file(
        &mut self,
        partial_len: Option<u64>,
    ) -> Result<String, String> {
        if let Some(mut file) = self.download.file.take() {
            if let Some(len) = partial_len {
                file.set_len(len)
                    .map_err(|e| format!("Failed to truncate partial download: {}", e))?;
            }
            file.flush()
                .map_err(|e| format!("Failed to flush download file: {}", e))?;
            file.sync_all()
                .map_err(|e| format!("Failed to sync download file: {}", e))?;
        }

        let temp_path = self
            .download
            .temp_path
            .clone()
            .ok_or_else(|| "Download temp path is missing".to_string())?;
        let configured_final_path = self
            .download
            .final_path
            .take()
            .ok_or_else(|| "Download final path is missing".to_string())?;
        let resolved_final_path = match detect_remote_log_extension(&temp_path) {
            Some(extension)
                if configured_final_path
                    .extension()
                    .and_then(|value| value.to_str())
                    .is_none_or(|value| !value.eq_ignore_ascii_case(extension)) =>
            {
                let root = self
                    .download_root
                    .as_ref()
                    .ok_or_else(|| "Download directory is not configured".to_string())?
                    .join(remote_log_directory_for_extension(extension));
                std::fs::create_dir_all(&root)
                    .map_err(|e| format!("Failed to create download dir {:?}: {}", root, e))?;
                unique_remote_log_path(&root, self.download.log_id, extension)
            }
            _ => configured_final_path,
        };
        let final_path = match partial_len {
            Some(_) => partial_remote_log_path(&resolved_final_path),
            None => resolved_final_path,
        };

        std::fs::rename(&temp_path, &final_path)
            .map_err(|e| format!("Failed to move download to {:?}: {}", final_path, e))?;
        self.download.temp_path = None;
        self.download.final_path = None;

        Ok(final_path.to_string_lossy().to_string())
    }
    pub(super) fn discard_temp_download(&mut self) {
        self.download.file = None;
        if let Some(temp_path) = self.download.temp_path.take() {
            let _ = std::fs::remove_file(temp_path);
        }
        self.download.final_path = None;
    }
}

pub(super) fn remote_log_directory_for_extension(extension: &str) -> &'static str {
    match extension {
        "ulg" => "ulg",
        "hlg" => "hlg",
        _ => "hlog",
    }
}

pub(super) fn detect_remote_log_extension(path: &std::path::Path) -> Option<&'static str> {
    let mut file = File::open(path).ok()?;
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).ok()?;
    match &magic {
        b"HLOG" => Some("hlog"),
        b"ULog" => Some("ulg"),
        b"HLG\0" => Some("hlg"),
        _ => None,
    }
}

pub(super) fn unique_remote_log_path(
    root: &std::path::Path,
    log_id: u32,
    extension: &str,
) -> PathBuf {
    unique_named_remote_log_path(root, &format!("LOG{log_id:05}.{extension}"))
}

fn unique_named_remote_log_path(root: &std::path::Path, name: &str) -> PathBuf {
    let path = std::path::Path::new(name);
    let name_stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("LOG");
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("log");
    for suffix in 0.. {
        let stem = if suffix == 0 {
            name_stem.to_string()
        } else {
            format!("{name_stem}_{suffix}")
        };
        let candidate = root.join(format!("{}.{}", stem, extension));
        let temp_candidate = candidate.with_extension(format!("{}.download", extension));
        if !candidate.exists() && !temp_candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}

pub(super) fn partial_remote_log_path(final_path: &std::path::Path) -> PathBuf {
    let parent = final_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new(""));
    let stem = final_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("LOG");
    let extension = final_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("log");

    for suffix in 0.. {
        let candidate_stem = if suffix == 0 {
            format!("{}.partial", stem)
        } else {
            format!("{}.partial_{}", stem, suffix)
        };
        let candidate = parent.join(format!("{}.{}", candidate_stem, extension));
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!()
}
