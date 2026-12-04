//! Document paths and file locations, archive reads, recovery discovery, and diagnostic exports.
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub(crate) const MAX_SESSION_ARCHIVE_BYTES: u64 = 500 * 1024 * 1024;
const DOCUMENTS_APP_DIR_NAME: &str = "uav-gcs";
const SESSION_ARCHIVE_DIR_NAME: &str = "session";
const SESSION_RECOVERY_DIR_NAME: &str = "recovery";
const HLOG_DIR_NAME: &str = "hlog";
const ULG_DIR_NAME: &str = "ulg";
const LAN_DIR_NAME: &str = "lan";
const MAX_DIAGNOSTICS_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveSessionArchiveResult {
    pub(crate) path: String,
    pub(crate) bytes_written: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionArchiveDirectoryResult {
    pub(crate) path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentPathInfo {
    pub(crate) exists: bool,
    pub(crate) is_file: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionRecoveryInfo {
    pub(crate) session_id: String,
    pub(crate) path: String,
    pub(crate) modified_at_ms: u64,
    pub(crate) size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppRuntimeInfo {
    pub(crate) package_version: String,
    pub(crate) platform: String,
    pub(crate) architecture: String,
    pub(crate) app_data_dir: String,
    pub(crate) documents_dir: String,
}

#[tauri::command]
pub(crate) fn ensure_session_archive_directory(
    app_handle: AppHandle,
) -> Result<SessionArchiveDirectoryResult, String> {
    let app_dir = ensure_app_document_directories(&app_handle)?;
    Ok(SessionArchiveDirectoryResult {
        path: app_dir
            .join(SESSION_ARCHIVE_DIR_NAME)
            .to_string_lossy()
            .to_string(),
    })
}

pub(crate) fn ensure_app_document_directories(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let documents = app_handle
        .path()
        .document_dir()
        .map_err(|e| format!("Failed to resolve documents directory: {}", e))?;
    let app_dir = documents.join(DOCUMENTS_APP_DIR_NAME);

    for directory in [SESSION_ARCHIVE_DIR_NAME, HLOG_DIR_NAME, ULG_DIR_NAME] {
        let path = app_dir.join(directory);
        std::fs::create_dir_all(&path)
            .map_err(|e| format!("Failed to create directory {}: {}", path.display(), e))?;
    }

    Ok(app_dir)
}

/// The LAN Transfer folder shared by every process on this computer: received files and
/// conversation records. The LAN service creates it in its own worker.
pub(crate) fn lan_dir(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let documents = app_handle
        .path()
        .document_dir()
        .map_err(|e| format!("Failed to resolve documents directory: {}", e))?;
    Ok(documents.join(DOCUMENTS_APP_DIR_NAME).join(LAN_DIR_NAME))
}

pub(crate) fn ensure_recovery_directory(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let directory = ensure_app_document_directories(app_handle)?
        .join(SESSION_ARCHIVE_DIR_NAME)
        .join(SESSION_RECOVERY_DIR_NAME);
    std::fs::create_dir_all(&directory).map_err(|e| {
        format!(
            "Failed to create recovery directory {}: {}",
            directory.display(),
            e
        )
    })?;
    Ok(directory)
}

pub(crate) fn safe_session_file_id(session_id: &str) -> Result<String, String> {
    let sanitized: String = session_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
        .collect();
    if sanitized.is_empty() || sanitized != session_id {
        return Err("Session id contains unsupported path characters".into());
    }
    Ok(sanitized)
}

#[tauri::command]
pub(crate) async fn inspect_document_path(path: String) -> Result<DocumentPathInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(path);
        match std::fs::metadata(path) {
            Ok(metadata) => Ok(DocumentPathInfo {
                exists: true,
                is_file: metadata.is_file(),
            }),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(DocumentPathInfo {
                exists: false,
                is_file: false,
            }),
            Err(error) => Err(format!("Failed to inspect document path: {}", error)),
        }
    })
    .await
    .map_err(|error| format!("Document inspection task failed: {}", error))?
}

#[tauri::command]
pub(crate) async fn reveal_document_location(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.trim().is_empty() {
            return Err("Document path is empty".into());
        }
        let metadata = std::fs::metadata(&path)
            .map_err(|error| format!("Could not locate document {}: {}", path, error))?;
        if !metadata.is_file() {
            return Err(format!("Document path is not a file: {}", path));
        }
        tauri_plugin_opener::reveal_item_in_dir(&path)
            .map_err(|error| format!("Could not open file location for {}: {}", path, error))
    })
    .await
    .map_err(|error| format!("Open file location task failed: {}", error))?
}

#[tauri::command]
pub(crate) async fn list_session_recoveries(
    app_handle: AppHandle,
) -> Result<Vec<SessionRecoveryInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = ensure_recovery_directory(&app_handle)?;
        let mut recoveries = Vec::new();
        for entry in std::fs::read_dir(&directory)
            .map_err(|error| format!("Failed to list recovery snapshots: {}", error))?
        {
            let entry =
                entry.map_err(|error| format!("Failed to read recovery entry: {}", error))?;
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("ugs") {
                continue;
            }
            let Some(session_id) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            let metadata = entry
                .metadata()
                .map_err(|error| format!("Failed to inspect recovery snapshot: {}", error))?;
            let modified_at_ms = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            recoveries.push(SessionRecoveryInfo {
                session_id: session_id.to_string(),
                path: path.to_string_lossy().to_string(),
                modified_at_ms,
                size_bytes: metadata.len(),
            });
        }
        recoveries.sort_by_key(|entry| std::cmp::Reverse(entry.modified_at_ms));
        Ok(recoveries)
    })
    .await
    .map_err(|error| format!("Recovery list task failed: {}", error))?
}

#[tauri::command]
pub(crate) async fn delete_session_recovery(
    app_handle: AppHandle,
    session_id: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session_id = safe_session_file_id(&session_id)?;
        let path = ensure_recovery_directory(&app_handle)?.join(format!("{}.ugs", session_id));
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!(
                "Failed to delete recovery snapshot {}: {}",
                path.display(),
                error
            )),
        }
    })
    .await
    .map_err(|error| format!("Recovery delete task failed: {}", error))?
}

#[tauri::command]
pub(crate) async fn clear_session_recoveries(app_handle: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = ensure_recovery_directory(&app_handle)?;
        for entry in std::fs::read_dir(&directory)
            .map_err(|error| format!("Failed to list recovery snapshots: {}", error))?
        {
            let path = entry
                .map_err(|error| format!("Failed to read recovery entry: {}", error))?
                .path();
            if matches!(
                path.extension().and_then(|value| value.to_str()),
                Some("ugs" | "tmp")
            ) {
                std::fs::remove_file(&path).map_err(|error| {
                    format!(
                        "Failed to remove recovery snapshot {}: {}",
                        path.display(),
                        error
                    )
                })?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("Recovery cleanup task failed: {}", error))?
}

#[tauri::command]
pub(crate) async fn save_diagnostics_log(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if path.trim().is_empty() {
            return Err("Diagnostics path is empty".into());
        }
        if content.len() > MAX_DIAGNOSTICS_BYTES {
            return Err(format!(
                "Diagnostics export exceeds {} bytes",
                MAX_DIAGNOSTICS_BYTES
            ));
        }
        crate::archive::write_text_document(Path::new(&path), &content)
            .map_err(|error| format!("Failed to export diagnostics to {}: {}", path, error))
    })
    .await
    .map_err(|error| format!("Diagnostics export task failed: {}", error))?
}

#[tauri::command]
pub(crate) fn get_app_runtime_info(app_handle: AppHandle) -> Result<AppRuntimeInfo, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve application data directory: {}", error))?;
    let documents_dir = app_handle
        .path()
        .document_dir()
        .map_err(|error| format!("Failed to resolve documents directory: {}", error))?
        .join(DOCUMENTS_APP_DIR_NAME);
    Ok(AppRuntimeInfo {
        package_version: app_handle.package_info().version.to_string(),
        platform: std::env::consts::OS.to_string(),
        architecture: std::env::consts::ARCH.to_string(),
        app_data_dir: app_data_dir.to_string_lossy().to_string(),
        documents_dir: documents_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub(crate) async fn load_session_archive(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || read_archive(path).map(tauri::ipc::Response::new))
        .await
        .map_err(|error| format!("Archive read task failed: {error}"))?
}

fn read_archive(path: String) -> Result<Vec<u8>, String> {
    if path.trim().is_empty() {
        return Err("Archive path is empty".into());
    }

    let path_buf = PathBuf::from(&path);
    if !path_buf.exists() {
        return Err(format!("Archive file not found: {}", path_buf.display()));
    }
    if !path_buf.is_file() {
        return Err(format!(
            "Archive path is not a file: {}",
            path_buf.display()
        ));
    }
    let file = std::fs::File::open(&path_buf)
        .map_err(|e| format!("Failed to open archive {}: {}", path_buf.display(), e))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("Failed to inspect archive {}: {}", path_buf.display(), e))?;
    if metadata.len() > MAX_SESSION_ARCHIVE_BYTES {
        return Err(format!(
            "Archive file is too large: {} bytes (limit {} bytes)",
            metadata.len(),
            MAX_SESSION_ARCHIVE_BYTES
        ));
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_SESSION_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Failed to read archive {}: {}", path_buf.display(), e))?;
    if bytes.len() as u64 > MAX_SESSION_ARCHIVE_BYTES {
        return Err(format!("Archive exceeds {MAX_SESSION_ARCHIVE_BYTES} bytes"));
    }
    Ok(bytes)
}
