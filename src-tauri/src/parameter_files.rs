//! Bounded local parameter profile files. Device validation lives in the parameter service.
use std::fs::File;
use std::io::Read;
use std::path::Path;

const MAX_PROFILE_BYTES: u64 = 4 * 1024 * 1024;

fn validate_content(content: &str) -> Result<(), String> {
    if content.len() as u64 > MAX_PROFILE_BYTES {
        return Err("Parameter file exceeds 4 MiB".into());
    }
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|error| format!("Parameter file is not valid JSON: {error}"))?;
    if !matches!(
        value["format"].as_str(),
        Some("uav-gcs-parameter-diff" | "uav-gcs-parameters")
    ) || value["version"] != 1
        || value["protocol"] != "hammer"
        || !value["parameters"].is_array()
    {
        return Err("Unsupported parameter file format or version".into());
    }
    Ok(())
}

fn read_profile(path: &Path) -> Result<String, String> {
    let file =
        File::open(path).map_err(|error| format!("Could not open parameter file: {error}"))?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Parameter path is not a file".into());
    }
    if metadata.len() > MAX_PROFILE_BYTES {
        return Err("Parameter file exceeds 4 MiB".into());
    }
    let mut content = String::new();
    // Bound the read even if another process grows the file after metadata().
    file.take(MAX_PROFILE_BYTES + 1)
        .read_to_string(&mut content)
        .map_err(|error| format!("Could not read parameter file: {error}"))?;
    validate_content(&content)?;
    Ok(content)
}

fn write_profile(path: &Path, content: &str) -> Result<(), String> {
    validate_content(content)?;
    crate::archive::write_text_document(path, content)
        .map_err(|error| format!("Could not save parameter file: {error}"))
}

#[tauri::command]
pub(crate) async fn read_parameter_profile(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_profile(Path::new(&path)))
        .await
        .map_err(|error| format!("Parameter file read task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn write_parameter_profile(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_profile(Path::new(&path), &content))
        .await
        .map_err(|error| format!("Parameter file save task failed: {error}"))?
}

#[cfg(test)]
#[path = "../../test/rust/parameter_files.rs"]
mod tests;
