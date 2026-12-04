use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

pub(super) const MAX_DIRECTORIES: usize = 16;
pub(super) const MAX_PATH_BYTES: usize = 4096;
const OUTSIDE_GRANT: &str = "The path is outside this MCP client's authorized directories.";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Access {
    Read,
    Write,
}

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
pub(super) struct AuthorizedDirectory {
    chosen: PathBuf,
    pub(super) canonical: PathBuf,
}

pub(super) fn validate_directory_paths(paths: &[String]) -> Result<(), String> {
    if paths.len() > MAX_DIRECTORIES {
        return Err("Too many MCP directories.".into());
    }
    for path in paths {
        checked_path(Path::new(path))?;
    }
    Ok(())
}

pub(super) fn authorize_directories(
    paths: Vec<String>,
    existing: &[AuthorizedDirectory],
) -> Result<Vec<AuthorizedDirectory>, String> {
    validate_directory_paths(&paths)?;
    let mut authorized = Vec::new();
    for path in paths {
        let chosen = PathBuf::from(path);
        let mut retained = false;
        for directory in existing
            .iter()
            .filter(|root| root.chosen == chosen || root.canonical == chosen)
        {
            retained = true;
            if !authorized.contains(directory) {
                authorized.push(directory.clone());
            }
        }
        if retained {
            continue;
        }
        let canonical = fs::canonicalize(&chosen)
            .map_err(|_| "An authorized MCP directory could not be opened.")?;
        if !canonical.is_dir() || canonical.to_str().is_none() {
            return Err("An authorized MCP path must be a directory with a UTF-8 path.".into());
        }
        let directory = AuthorizedDirectory { chosen, canonical };
        if !authorized.contains(&directory) {
            authorized.push(directory);
        }
    }
    if authorized.len() > MAX_DIRECTORIES {
        return Err("Too many MCP directories.".into());
    }
    Ok(authorized)
}

pub(super) fn directory_names(directories: &[AuthorizedDirectory]) -> Vec<String> {
    let mut names = Vec::new();
    for directory in directories {
        let name = directory.canonical.to_string_lossy();
        if !names.iter().any(|existing| existing == &name) {
            names.push(name.into_owned());
        }
    }
    names
}

pub(super) fn resolve_path(
    roots: &[AuthorizedDirectory],
    path: &Path,
    access: Access,
) -> Result<PathBuf, String> {
    checked_path(path)?;
    // Check lexical ancestry before probing the filesystem. Resolve the suffix from the
    // directory captured at grant time if the user selected it through a symlink.
    let candidate = roots.iter().find_map(|root| {
        path.strip_prefix(&root.chosen)
            .or_else(|_| path.strip_prefix(&root.canonical))
            .ok()
            .filter(|relative| !relative.as_os_str().is_empty())
            .map(|relative| root.canonical.join(relative))
    });
    let candidate = candidate.ok_or(OUTSIDE_GRANT)?;
    let name = candidate.file_name().ok_or("A file path is required.")?;
    let parent = fs::canonicalize(candidate.parent().ok_or(OUTSIDE_GRANT)?)
        .map_err(|_| "The parent directory does not exist or could not be opened.")?;
    if !roots.iter().any(|root| parent.starts_with(&root.canonical)) {
        return Err(OUTSIDE_GRANT.into());
    }
    if !parent.is_dir() {
        return Err("The parent path must be a directory.".into());
    }
    let path = parent.join(name);

    match access {
        Access::Read => {
            let target = fs::canonicalize(&path).map_err(|_| "The file could not be opened.")?;
            if !roots.iter().any(|root| target.starts_with(&root.canonical)) {
                return Err(OUTSIDE_GRANT.into());
            }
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
        || path.components().any(|part| match part {
            Component::ParentDir => true,
            #[cfg(windows)]
            Component::Prefix(prefix) => !matches!(
                prefix.kind(),
                std::path::Prefix::Disk(_)
                    | std::path::Prefix::UNC(_, _)
                    | std::path::Prefix::VerbatimDisk(_)
                    | std::path::Prefix::VerbatimUNC(_, _)
            ),
            #[cfg(windows)]
            Component::Normal(name) => !safe_windows_component(name),
            _ => false,
        })
    {
        return Err("An absolute MCP file path without parent traversal is required.".into());
    }
    Ok(())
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
