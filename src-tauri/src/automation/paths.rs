use serde::Deserialize;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const MAX_PATH_BYTES: usize = 4096;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Access {
    Read,
    Write,
}

/// Resolves an absolute path chosen by an MCP client. Reads must name an existing regular file;
/// writes may name a new file or replace a regular file in an existing directory.
pub(super) fn resolve_path(path: &Path, access: Access) -> Result<PathBuf, String> {
    checked_path(path)?;
    let name = path.file_name().ok_or("A file path is required.")?;
    let parent = fs::canonicalize(path.parent().ok_or("A file path is required.")?)
        .map_err(|_| "The parent directory does not exist or could not be opened.")?;
    if !parent.is_dir() {
        return Err("The parent path must be a directory.".into());
    }
    let path = parent.join(name);

    match access {
        Access::Read => {
            let target = fs::canonicalize(&path).map_err(|_| "The file could not be opened.")?;
            if !target.is_file() {
                return Err("The path must refer to a regular file.".into());
            }
            Ok(target)
        }
        Access::Write => match fs::symlink_metadata(&path) {
            Ok(metadata) if regular_output(&metadata) => Ok(path),
            Ok(_) => Err("The output must be a regular file or a new path.".into()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(path),
            Err(_) => Err("The output path could not be inspected.".into()),
        },
    }
}

fn checked_path(path: &Path) -> Result<(), String> {
    if path.as_os_str().len() > MAX_PATH_BYTES
        || !path.is_absolute()
        || path.as_os_str().as_encoded_bytes().contains(&0)
        || !safe_components(path)
    {
        return Err("An absolute file path is required.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn safe_components(_path: &Path) -> bool {
    true
}

/// Device names and alternate data streams would redirect a file write on Windows.
#[cfg(windows)]
fn safe_components(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    path.components().all(|part| match part {
        Component::Prefix(prefix) => matches!(
            prefix.kind(),
            Prefix::Disk(_)
                | Prefix::UNC(_, _)
                | Prefix::VerbatimDisk(_)
                | Prefix::VerbatimUNC(_, _)
        ),
        Component::Normal(name) => safe_windows_component(name),
        _ => true,
    })
}

#[cfg(windows)]
fn safe_windows_component(name: &std::ffi::OsStr) -> bool {
    let Some(name) = name.to_str() else {
        return false;
    };
    if name.contains([':', '<', '>', '"', '|', '?', '*', '/', '\\'])
        || name.ends_with(['.', ' '])
        || name.chars().any(|character| character < ' ')
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return false;
    }
    let port = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    !port.is_some_and(|number| {
        matches!(number.as_bytes(), [b'0'..=b'9']) || matches!(number, "¹" | "²" | "³")
    })
}

fn regular_output(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.is_file()
}

#[cfg(test)]
#[path = "../../../test/rust/automation/paths.rs"]
mod tests;
