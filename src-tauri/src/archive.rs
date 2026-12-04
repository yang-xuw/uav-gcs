//! Atomic writes for archives, decoded messages, parameter profiles, and diagnostics.
use crate::documents::{
    ensure_recovery_directory, safe_session_file_id, SaveSessionArchiveResult,
    MAX_SESSION_ARCHIVE_BYTES,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, State};

const MAX_CHUNK_BYTES: usize = 1024 * 1024;
const MAX_ACTIVE_WRITES: usize = 8;

#[derive(Clone, Copy, PartialEq)]
enum WriteKind {
    Archive,
    Text,
}

struct PendingDocument {
    kind: WriteKind,
    path: PathBuf,
    temporary: PathBuf,
    file: Option<File>,
    bytes: u64,
}

impl Drop for PendingDocument {
    fn drop(&mut self) {
        self.file.take();
        let _ = std::fs::remove_file(&self.temporary);
    }
}

impl PendingDocument {
    fn begin(path: PathBuf, id: u64, kind: WriteKind) -> Result<Self, String> {
        let filename = path
            .file_name()
            .ok_or("Document path has no filename")?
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
            .map_err(|error| format!("Could not create temporary file: {error}"))?;
        Ok(Self {
            kind,
            path,
            temporary,
            file: Some(file),
            bytes: 0,
        })
    }

    fn append(&mut self, chunk: &str) -> Result<(), String> {
        if chunk.len() > MAX_CHUNK_BYTES {
            return Err("Write chunk exceeds 1 MiB".into());
        }
        if self.kind == WriteKind::Archive
            && self.bytes + chunk.len() as u64 > MAX_SESSION_ARCHIVE_BYTES
        {
            return Err(format!("Archive exceeds {MAX_SESSION_ARCHIVE_BYTES} bytes"));
        }
        self.write_content(chunk.as_bytes())
    }

    fn write_content(&mut self, content: &[u8]) -> Result<(), String> {
        self.file
            .as_mut()
            .ok_or("Document is already closed")?
            .write_all(content)
            .map_err(|error| format!("Could not write file: {error}"))?;
        self.bytes += content.len() as u64;
        Ok(())
    }

    fn finish(mut self) -> Result<SaveSessionArchiveResult, String> {
        let mut file = self.file.take().ok_or("Document is already closed")?;
        if self.kind == WriteKind::Archive {
            file.seek(SeekFrom::Start(0))
                .map_err(|error| error.to_string())?;
            // Validate JSON without allocating a second archive-sized object tree.
            let mut json = serde_json::Deserializer::from_reader(BufReader::new(&mut file));
            serde::de::IgnoredAny::deserialize(&mut json)
                .map_err(|error| format!("Invalid archive JSON: {error}"))?;
            json.end()
                .map_err(|error| format!("Invalid archive JSON: {error}"))?;
        }
        file.sync_all()
            .map_err(|error| format!("Could not flush file: {error}"))?;
        drop(file);
        std::fs::rename(&self.temporary, &self.path)
            .map_err(|error| format!("Could not finalize file: {error}"))?;
        Ok(SaveSessionArchiveResult {
            path: self.path.to_string_lossy().into_owned(),
            bytes_written: self.bytes,
        })
    }
}

pub(crate) fn write_text_document(path: &Path, content: &str) -> Result<(), String> {
    let mut document = PendingDocument::begin(path.to_path_buf(), 0, WriteKind::Text)?;
    document.write_content(content.as_bytes())?;
    document.finish().map(|_| ())
}

#[derive(Default)]
struct Writes {
    next_id: u64,
    pending: HashMap<u64, PendingDocument>,
}

#[derive(Default, Clone)]
pub(crate) struct DocumentWrites(Arc<Mutex<Writes>>);

impl DocumentWrites {
    fn begin(&self, path: PathBuf, kind: WriteKind) -> Result<u64, String> {
        let mut writes = self.0.lock().map_err(|_| "Document writer lock poisoned")?;
        if writes.pending.len() >= MAX_ACTIVE_WRITES {
            return Err("Too many active document writes".into());
        }
        writes.next_id += 1;
        let id = writes.next_id;
        let archive = PendingDocument::begin(path, id, kind)?;
        writes.pending.insert(id, archive);
        Ok(id)
    }

    fn append(&self, id: u64, chunk: &str) -> Result<(), String> {
        let mut writes = self.0.lock().map_err(|_| "Document writer lock poisoned")?;
        let result = writes
            .pending
            .get_mut(&id)
            .ok_or("Unknown document write")?
            .append(chunk);
        if result.is_err() {
            writes.pending.remove(&id);
        }
        result
    }

    fn take(&self, id: u64) -> Result<PendingDocument, String> {
        self.0
            .lock()
            .map_err(|_| "Document writer lock poisoned")?
            .pending
            .remove(&id)
            .ok_or_else(|| "Unknown document write".into())
    }
}

#[tauri::command]
pub(crate) async fn begin_session_archive_write(
    app_handle: AppHandle,
    state: State<'_, DocumentWrites>,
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
        writes.begin(destination, WriteKind::Archive)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn begin_message_export(
    state: State<'_, DocumentWrites>,
    path: PathBuf,
) -> Result<u64, String> {
    let extension = path
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(extension.as_str(), "csv" | "json" | "jsonl") {
        return Err("Choose a .csv, .json or .jsonl export file".into());
    }
    let writes = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || writes.begin(path, WriteKind::Text))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn append_document_write(
    state: State<'_, DocumentWrites>,
    write_id: u64,
    chunk: String,
) -> Result<(), String> {
    let writes = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || writes.append(write_id, &chunk))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn finish_document_write(
    state: State<'_, DocumentWrites>,
    write_id: u64,
) -> Result<SaveSessionArchiveResult, String> {
    let archive = state.take(write_id)?;
    tauri::async_runtime::spawn_blocking(move || archive.finish())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn abort_document_write(
    state: State<'_, DocumentWrites>,
    write_id: u64,
) -> Result<(), String> {
    // Idempotent: append/finish errors may already have removed the transaction.
    drop(state.take(write_id));
    Ok(())
}

#[cfg(test)]
#[path = "../../test/rust/archive.rs"]
mod tests;
