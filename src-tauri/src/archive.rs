//! Bounded archive writes. Failed/cancelled saves never replace the destination.
use crate::documents::{
    ensure_recovery_directory, safe_session_file_id, SaveSessionArchiveResult,
    MAX_SESSION_ARCHIVE_BYTES,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Seek, SeekFrom, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};

const MAX_CHUNK_BYTES: usize = 1024 * 1024;
const MAX_ACTIVE_WRITES: usize = 8;

struct PendingArchive {
    path: PathBuf,
    temporary: PathBuf,
    file: Option<File>,
    bytes: u64,
}

impl Drop for PendingArchive {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.temporary);
    }
}

impl PendingArchive {
    fn begin(path: PathBuf, id: u64) -> Result<Self, String> {
        let filename = path
            .file_name()
            .ok_or("Archive path has no filename")?
            .to_string_lossy();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let temporary = path.with_file_name(format!(
            ".{filename}.{}.{stamp}.{id}.tmp",
            std::process::id()
        ));
        let file = OpenOptions::new()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&temporary)
            .map_err(|error| format!("Could not create archive temporary file: {error}"))?;
        Ok(Self {
            path,
            temporary,
            file: Some(file),
            bytes: 0,
        })
    }

    fn append(&mut self, chunk: &str) -> Result<(), String> {
        if chunk.len() > MAX_CHUNK_BYTES {
            return Err("Archive chunk exceeds 1 MiB".into());
        }
        if self.bytes + chunk.len() as u64 > MAX_SESSION_ARCHIVE_BYTES {
            return Err(format!("Archive exceeds {MAX_SESSION_ARCHIVE_BYTES} bytes"));
        }
        self.file
            .as_mut()
            .ok_or("Archive is already closed")?
            .write_all(chunk.as_bytes())
            .map_err(|error| format!("Could not write archive: {error}"))?;
        self.bytes += chunk.len() as u64;
        Ok(())
    }

    fn finish(mut self) -> Result<SaveSessionArchiveResult, String> {
        let mut file = self.file.take().ok_or("Archive is already closed")?;
        file.seek(SeekFrom::Start(0))
            .map_err(|error| error.to_string())?;
        // Validate JSON without allocating a second archive-sized object tree.
        let mut json = serde_json::Deserializer::from_reader(BufReader::new(&mut file));
        serde::de::IgnoredAny::deserialize(&mut json)
            .map_err(|error| format!("Invalid archive JSON: {error}"))?;
        json.end()
            .map_err(|error| format!("Invalid archive JSON: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("Could not flush archive: {error}"))?;
        drop(file);
        std::fs::rename(&self.temporary, &self.path)
            .map_err(|error| format!("Could not finalize archive: {error}"))?;
        Ok(SaveSessionArchiveResult {
            path: self.path.to_string_lossy().into_owned(),
            bytes_written: self.bytes,
        })
    }
}

#[derive(Default)]
struct Writes {
    next_id: u64,
    pending: HashMap<u64, PendingArchive>,
}

#[derive(Default, Clone)]
pub(crate) struct ArchiveWrites(Arc<Mutex<Writes>>);

impl ArchiveWrites {
    fn begin(&self, path: PathBuf) -> Result<u64, String> {
        let mut writes = self.0.lock().map_err(|_| "Archive writer lock poisoned")?;
        if writes.pending.len() >= MAX_ACTIVE_WRITES {
            return Err("Too many active archive writes".into());
        }
        writes.next_id += 1;
        let id = writes.next_id;
        let archive = PendingArchive::begin(path, id)?;
        writes.pending.insert(id, archive);
        Ok(id)
    }

    fn append(&self, id: u64, chunk: &str) -> Result<(), String> {
        let mut writes = self.0.lock().map_err(|_| "Archive writer lock poisoned")?;
        let result = writes
            .pending
            .get_mut(&id)
            .ok_or("Unknown archive write")?
            .append(chunk);
        if result.is_err() {
            writes.pending.remove(&id);
        }
        result
    }

    fn take(&self, id: u64) -> Result<PendingArchive, String> {
        self.0
            .lock()
            .map_err(|_| "Archive writer lock poisoned")?
            .pending
            .remove(&id)
            .ok_or_else(|| "Unknown archive write".into())
    }
}

#[tauri::command]
pub(crate) async fn begin_session_archive_write(
    app_handle: AppHandle,
    state: State<'_, ArchiveWrites>,
    path: Option<String>,
    recovery_session_id: Option<String>,
) -> Result<u64, String> {
    let writes = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let destination = match (path, recovery_session_id) {
            (Some(path), None) if !path.trim().is_empty() => PathBuf::from(path),
            (None, Some(id)) => ensure_recovery_directory(&app_handle)?
                .join(format!("{}.ugs", safe_session_file_id(&id)?)),
            _ => return Err("Specify exactly one archive path or recovery session".into()),
        };
        writes.begin(destination)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn append_session_archive_write(
    state: State<'_, ArchiveWrites>,
    write_id: u64,
    chunk: String,
) -> Result<(), String> {
    let writes = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || writes.append(write_id, &chunk))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn finish_session_archive_write(
    state: State<'_, ArchiveWrites>,
    write_id: u64,
) -> Result<SaveSessionArchiveResult, String> {
    let archive = state.take(write_id)?;
    tauri::async_runtime::spawn_blocking(move || archive.finish())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn abort_session_archive_write(
    state: State<'_, ArchiveWrites>,
    write_id: u64,
) -> Result<(), String> {
    // Idempotent: append/finish errors may already have removed the transaction.
    drop(state.take(write_id));
    Ok(())
}

#[cfg(test)]
#[path = "../../test/rust/archive.rs"]
mod tests;
