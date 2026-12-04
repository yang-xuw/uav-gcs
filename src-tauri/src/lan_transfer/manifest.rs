use super::timestamp_ms;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::path::{Path, PathBuf};

pub(super) const MAX_MANIFEST_BYTES: usize = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 32_768;
const MAX_DEPTH: usize = 64;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceInfo {
    path: PathBuf,
    name: String,
    directory: bool,
    bytes: Option<u64>,
    created_at_ms: Option<u64>,
    modified_at_ms: Option<u64>,
}

pub(super) fn describe(paths: Vec<PathBuf>) -> Result<Vec<SourceInfo>, String> {
    paths
        .into_iter()
        .map(|path| {
            let name = file_name(&path)?.to_owned();
            let metadata = regular_entry(&path)?;
            Ok(SourceInfo {
                path,
                name,
                directory: metadata.is_dir(),
                bytes: metadata.is_file().then_some(metadata.len()),
                created_at_ms: metadata.created().ok().and_then(timestamp_ms),
                modified_at_ms: metadata.modified().ok().and_then(timestamp_ms),
            })
        })
        .collect()
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Entry {
    File { path: String, size: u64 },
    Directory { path: String },
}

impl Entry {
    fn file(path: impl Into<String>, size: u64) -> Self {
        Self::File {
            path: path.into(),
            size,
        }
    }

    fn directory(path: impl Into<String>) -> Self {
        Self::Directory { path: path.into() }
    }

    pub(super) fn path(&self) -> &str {
        match self {
            Self::File { path, .. } | Self::Directory { path } => path,
        }
    }

    pub(super) fn size(&self) -> Option<u64> {
        match self {
            Self::File { size, .. } => Some(*size),
            Self::Directory { .. } => None,
        }
    }
}

pub(super) struct Manifest {
    pub entries: Vec<Entry>,
    pub roots: Vec<String>,
    pub file_count: usize,
    pub total_bytes: u64,
}

impl Manifest {
    pub(super) fn validate(entries: Vec<Entry>) -> Result<Self, String> {
        if entries.is_empty() || entries.len() > MAX_ENTRIES {
            return Err(format!(
                "Choose between 1 and {MAX_ENTRIES} files and directories."
            ));
        }

        let mut paths = HashSet::with_capacity(entries.len());
        let mut directories = HashSet::new();
        let mut roots = Vec::new();
        let mut file_count = 0;
        let mut total_bytes = 0_u64;
        for entry in &entries {
            let path = entry.path();
            validate_path(path)?;
            if !paths.insert(path.to_lowercase()) {
                return Err(format!("Conflicting name in the transfer: {path}"));
            }
            if let Some((parent, _)) = path.rsplit_once('/') {
                if !directories.contains(parent) {
                    return Err(format!("Missing parent directory for {path}"));
                }
            } else {
                roots.push(path.to_owned());
            }

            if let Some(size) = entry.size() {
                file_count += 1;
                total_bytes = total_bytes
                    .checked_add(size)
                    .ok_or("Transfer is too large.")?;
            } else {
                directories.insert(path);
            }
        }
        Ok(Self {
            entries,
            roots,
            file_count,
            total_bytes,
        })
    }
}

fn validate_path(path: &str) -> Result<(), String> {
    if path.len() > 4096 || path.split('/').count() > MAX_DEPTH {
        return Err(format!("Path is too long: {path}"));
    }
    for name in path.split('/') {
        validate_name(name)?;
    }
    Ok(())
}

pub(super) fn validate_name(name: &str) -> Result<(), String> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let device = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|number| {
            matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        });
    if name.is_empty()
        || name.encode_utf16().count() > 255
        || name.ends_with(['.', ' '])
        || device
        || name.chars().any(|ch| {
            ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
    {
        return Err(format!("Name cannot be transferred: {name:?}"));
    }
    Ok(())
}

pub(super) struct Selection {
    pub manifest: Manifest,
    pub source_paths: Vec<PathBuf>,
    files: HashMap<usize, PathBuf>,
}

impl Selection {
    pub(super) fn scan(paths: Vec<PathBuf>) -> Result<Self, String> {
        let mut scanned = Scan {
            entries: Vec::new(),
            files: HashMap::new(),
        };
        let mut roots = HashSet::new();
        let mut source_paths = Vec::new();
        for path in paths {
            let name = file_name(&path)?;
            let metadata = regular_entry(&path)?;
            let display = unique_name(name, metadata.is_dir(), &mut roots);
            let canonical = path
                .canonicalize()
                .map_err(|error| file_error(&path, error))?;
            scanned.add(canonical.clone(), display, metadata, 1)?;
            source_paths.push(canonical);
        }
        let manifest = Manifest::validate(scanned.entries)?;
        Ok(Self {
            manifest,
            source_paths,
            files: scanned.files,
        })
    }

    pub(super) fn open(&self, index: usize) -> Result<File, String> {
        let path = self
            .files
            .get(&index)
            .ok_or("File is missing from the selection.")?;
        let metadata = regular_entry(path)?;
        if !metadata.is_file()
            || path
                .canonicalize()
                .map_err(|error| file_error(path, error))?
                != *path
        {
            return Err(format!(
                "Selected file has moved or changed: {}",
                path.display()
            ));
        }
        let file = File::open(path).map_err(|error| file_error(path, error))?;
        let length = file
            .metadata()
            .map_err(|error| file_error(path, error))?
            .len();
        if self.manifest.entries[index].size() != Some(length) {
            return Err(format!("Selected file changed size: {}", path.display()));
        }
        Ok(file)
    }
}

struct Scan {
    entries: Vec<Entry>,
    files: HashMap<usize, PathBuf>,
}

impl Scan {
    fn add(
        &mut self,
        path: PathBuf,
        relative: String,
        metadata: Metadata,
        depth: usize,
    ) -> Result<(), String> {
        if self.entries.len() == MAX_ENTRIES || depth > MAX_DEPTH {
            return Err("The selection contains too many files or directory levels.".into());
        }
        if metadata.is_file() {
            self.files.insert(self.entries.len(), path);
            self.entries.push(Entry::file(relative, metadata.len()));
            return Ok(());
        }

        self.entries.push(Entry::directory(&relative));
        let available = MAX_ENTRIES - self.entries.len();
        let mut children = fs::read_dir(&path)
            .map_err(|error| file_error(&path, error))?
            .take(available + 1)
            .map(|entry| {
                entry
                    .map(|entry| entry.path())
                    .map_err(|error| file_error(&path, error))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if children.len() > available {
            return Err("The selection contains too many files and directories.".into());
        }
        children.sort_unstable();
        for child in children {
            let name = file_name(&child)?;
            let entry_path = format!("{relative}/{name}");
            let metadata = regular_entry(&child)?;
            self.add(child, entry_path, metadata, depth + 1)?;
        }
        Ok(())
    }
}

fn file_name(path: &Path) -> Result<&str, String> {
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| format!("Select a named file or folder: {}", path.display()))?;
    validate_name(name)?;
    Ok(name)
}

fn unique_name(name: &str, is_directory: bool, used: &mut HashSet<String>) -> String {
    let (stem, extension) = if is_directory {
        (name, "")
    } else {
        let stem = Path::new(name)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or(name);
        (stem, &name[stem.len()..])
    };
    let mut candidate = name.to_owned();
    let mut number = 2;
    while !used.insert(candidate.to_lowercase()) {
        candidate = format!("{stem} ({number}){extension}");
        number += 1;
    }
    candidate
}

pub(super) fn regular_entry(path: &Path) -> Result<Metadata, String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| file_error(path, error))?;
    #[cfg(windows)]
    let reparse_point = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse_point = false;

    if reparse_point || !(metadata.is_file() || metadata.is_dir()) {
        return Err(format!(
            "Select regular files and folders. Unsupported entry: {}",
            path.display()
        ));
    }
    Ok(metadata)
}

fn file_error(path: &Path, error: std::io::Error) -> String {
    format!("{}: {error}", path.display())
}

#[cfg(test)]
#[path = "../../../test/rust/lan_transfer/manifest.rs"]
mod tests;
