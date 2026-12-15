use super::http::{parse_digest, DIGEST_HEADER};
use super::manifest::{regular_entry, validate_name, Entry, Manifest};
use super::{random_id, timestamp_ms, TransferService, IDLE_TIMEOUT};
use http_body_util::BodyExt;
use hyper::body::{Bytes, Incoming as HttpBody};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use subtle::ConstantTimeEq;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

pub(super) const PENDING_TIMEOUT: Duration = Duration::from_secs(5 * 60);
pub(super) const TRANSFER_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const REPORT_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    Incoming,
    Outgoing,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Connecting,
    Pending,
    Running,
    Complete,
    Failed,
    Rejected,
    Cancelled,
    Expired,
}

impl Phase {
    pub fn active(self) -> bool {
        matches!(self, Self::Connecting | Self::Pending | Self::Running)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum TransferProgress {
    Unreported,
    Transferring,
    Saving,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TransferView {
    pub id: String,
    pub direction: Direction,
    pub peer: String,
    pub address: String,
    pub started_at_ms: u64,
    pub phase: Phase,
    pub file_count: usize,
    pub files_done: usize,
    pub total_bytes: u64,
    pub bytes: u64,
    pub progress: TransferProgress,
    pub roots: Vec<String>,
    pub root_count: usize,
    pub current_file: Option<String>,
    pub destination: Option<PathBuf>,
    /// Where each entry of `roots` was saved, once an incoming transfer is complete. A name that
    /// was already taken is saved with a numbered suffix, so these can differ from `roots`.
    pub saved: Vec<PathBuf>,
    pub error: Option<String>,
    pub retry: bool,
}

impl TransferView {
    pub fn new(
        id: String,
        direction: Direction,
        peer: String,
        address: String,
        manifest: &Manifest,
    ) -> Self {
        Self {
            id,
            direction,
            peer,
            address,
            started_at_ms: timestamp_ms(SystemTime::now()).unwrap_or_default(),
            phase: Phase::Pending,
            file_count: manifest.file_count,
            files_done: 0,
            total_bytes: manifest.total_bytes,
            bytes: 0,
            progress: TransferProgress::Unreported,
            roots: manifest.roots.iter().take(6).cloned().collect(),
            root_count: manifest.roots.len(),
            current_file: None,
            destination: None,
            saved: Vec::new(),
            error: None,
            retry: false,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Offer {
    pub id: String,
    pub sender: String,
    pub entries: Vec<Entry>,
    /// Sent only to receivers that advertise conversations: older receivers reject unknown fields.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender_id: Option<String>,
    /// The sender's listener port, so the receiver can answer without discovery.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_port: Option<u16>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Decision {
    pub phase: Phase,
    pub token: Option<String>,
    pub received_bytes: Option<u64>,
    /// The receiver accepts each file's SHA-256 as a trailer after the body, so the sender can
    /// hash while it streams instead of reading the file once before sending. Older receivers
    /// omit it and need the digest in a header.
    #[serde(default)]
    pub trailer_digest: bool,
}

pub(super) struct Incoming {
    pub id: String,
    pub peer: Ipv4Addr,
    pub manifest: Manifest,
    cancelled: CancellationToken,
    state: Mutex<ReceiveState>,
    operation: tokio::sync::Mutex<()>,
}

struct ReceiveState {
    view: TransferView,
    /// Saved name of each top-level entry; differs from the sent name when that was taken.
    names: HashMap<String, String>,
    token: Option<String>,
    completed: HashMap<usize, String>,
    saved_bytes: u64,
    activity: Instant,
}

impl Incoming {
    pub fn new(id: String, peer: Ipv4Addr, sender: String, manifest: Manifest) -> Self {
        let view = TransferView::new(
            id.clone(),
            Direction::Incoming,
            sender,
            peer.to_string(),
            &manifest,
        );
        Self {
            id,
            peer,
            manifest,
            cancelled: CancellationToken::new(),
            state: Mutex::new(ReceiveState {
                view,
                names: HashMap::new(),
                token: None,
                completed: HashMap::new(),
                saved_bytes: 0,
                activity: Instant::now(),
            }),
            operation: tokio::sync::Mutex::new(()),
        }
    }

    pub fn view(&self) -> TransferView {
        let state = self.state.lock().unwrap();
        let mut view = state.view.clone();
        if view.phase == Phase::Complete {
            if let Some(folder) = &view.destination {
                view.saved = view
                    .roots
                    .iter()
                    .map(|root| folder.join(saved_path(&state.names, root)))
                    .collect();
            }
        }
        view
    }

    pub fn matches_offer(&self, offer: &Offer, peer: Ipv4Addr) -> bool {
        self.peer == peer
            && self.state.lock().unwrap().view.peer == offer.sender
            && self.manifest.entries == offer.entries
    }

    pub fn decision(&self) -> Decision {
        let state = self.state.lock().unwrap();
        let phase = state.view.phase;
        Decision {
            phase,
            token: (phase == Phase::Running)
                .then(|| state.token.clone())
                .flatten(),
            received_bytes: Some(state.view.bytes),
            trailer_digest: true,
        }
    }

    pub async fn approve(self: &Arc<Self>, destination: PathBuf) -> Result<(), String> {
        let _operation = self
            .operation
            .try_lock()
            .map_err(|_| "This transfer is busy.")?;
        if self.decision().phase != Phase::Pending {
            return Err("This transfer request has ended.".into());
        }
        let token = random_id()?;
        let incoming = self.clone();
        let (folder, names) = tokio::task::spawn_blocking(move || {
            prepare_destination(&destination, &incoming.manifest)
        })
        .await
        .map_err(|error| error.to_string())??;

        let mut state = self.state.lock().unwrap();
        if state.view.phase != Phase::Pending {
            return Err("This transfer request has ended.".into());
        }
        state.view.destination = Some(folder);
        state.names = names;
        state.view.phase = if self.manifest.file_count == 0 {
            Phase::Complete
        } else {
            Phase::Running
        };
        state.token = Some(token);
        state.activity = Instant::now();
        Ok(())
    }

    pub fn cancel(&self, phase: Phase) -> bool {
        let mut state = self.state.lock().unwrap();
        if !state.view.phase.active() {
            return false;
        }
        end_receive(&mut state, phase);
        self.cancelled.cancel();
        true
    }

    pub fn expire(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        let timeout = match state.view.phase {
            Phase::Pending => PENDING_TIMEOUT,
            Phase::Running => TRANSFER_TIMEOUT,
            _ => return false,
        };
        if state.activity.elapsed() < timeout {
            return false;
        }
        end_receive(&mut state, Phase::Expired);
        self.cancelled.cancel();
        true
    }

    pub fn active(&self) -> bool {
        self.state.lock().unwrap().view.phase.active()
    }

    pub async fn upload(
        &self,
        service: &TransferService,
        index: usize,
        upload: Upload,
    ) -> Result<(), UploadError> {
        let _operation = self.operation.try_lock().map_err(|_| UploadError::Busy)?;
        let entry = self
            .manifest
            .entries
            .get(index)
            .ok_or(UploadError::InvalidFile)?;
        let length = entry.size().ok_or(UploadError::InvalidFile)?;
        if upload.length.is_some_and(|declared| declared != length) {
            return Err(UploadError::InvalidFile);
        }
        let completed = {
            let state = self.state.lock().unwrap();
            let authorized = state
                .token
                .as_ref()
                .is_some_and(|token| token.as_bytes().ct_eq(upload.token.as_bytes()).into());
            if !authorized || !matches!(state.view.phase, Phase::Running | Phase::Complete) {
                return Err(UploadError::NotAccepted);
            }
            state.completed.get(&index).cloned()
        };
        if let Some(saved) = completed {
            // A retry of a file already saved. A trailer digest arrives only after the body.
            let sent = match upload.digest {
                Some(digest) => digest,
                None => {
                    let mut body = UploadBody::new(upload, length);
                    while body.next(&self.cancelled).await?.is_some() {}
                    body.finish()?
                }
            };
            return if sent == saved {
                Ok(())
            } else {
                Err(UploadError::InvalidFile)
            };
        }
        let (destination, saved) = {
            let mut state = self.state.lock().unwrap();
            if !matches!(state.view.phase, Phase::Running | Phase::Complete) {
                return Err(UploadError::NotAccepted);
            }
            state.view.current_file = Some(entry.path().to_owned());
            state.view.error = None;
            state.view.progress = TransferProgress::Transferring;
            state.activity = Instant::now();
            let destination = state
                .view
                .destination
                .clone()
                .ok_or(UploadError::NotAccepted)?;
            (destination, saved_path(&state.names, entry.path()))
        };
        service.changed();

        let target = destination.join(&saved);
        let outcome = self
            .write_file(service, &target, UploadBody::new(upload, length))
            .await;
        let mut state = self.state.lock().unwrap();
        let running = state.view.phase == Phase::Running;
        if let Ok((temporary, digest, length)) = outcome {
            // Keep the phase check and the no-overwrite commit under the same lock.
            if running {
                let top_level = !entry.path().contains('/');
                match commit_file(
                    &mut state.names,
                    entry.path(),
                    &destination,
                    &target,
                    temporary,
                    top_level,
                ) {
                    Ok(()) => {
                        state.completed.insert(index, digest);
                        state.saved_bytes += length;
                        state.view.bytes = state.saved_bytes;
                        state.view.files_done = state.completed.len();
                        state.view.current_file = None;
                        state.view.progress = TransferProgress::Unreported;
                        state.activity = Instant::now();
                        if state.view.files_done == self.manifest.file_count {
                            state.view.phase = Phase::Complete;
                        }
                        service.changed();
                        return Ok(());
                    }
                    Err(error) => {
                        return record_upload_error(service, &mut state, UploadError::Disk(error))
                    }
                }
            }
            return Err(UploadError::NotAccepted);
        }
        let error = outcome.err().expect("upload error");
        if running {
            return record_upload_error(service, &mut state, error);
        }
        Err(error)
    }

    async fn write_file(
        &self,
        service: &TransferService,
        target: &Path,
        mut body: UploadBody,
    ) -> Result<(tempfile::TempPath, String, u64), UploadError> {
        let parent = target.parent().ok_or(UploadError::InvalidFile)?;
        let actual = parent.canonicalize().map_err(disk_error)?;
        if actual != parent || !regular_entry(parent).map_err(UploadError::Disk)?.is_dir() {
            return Err(UploadError::InvalidFile);
        }
        let (file, temporary) = tempfile::Builder::new()
            .prefix(".gcs-transfer-")
            .suffix(".part")
            .tempfile_in(parent)
            .map_err(disk_error)?
            .into_parts();
        let mut output = tokio::fs::File::from_std(file);
        let mut last_report = Instant::now();
        while let Some(bytes) = body.next(&self.cancelled).await? {
            output.write_all(&bytes).await.map_err(disk_error)?;
            if last_report.elapsed() >= REPORT_INTERVAL {
                self.report_progress(service, body.received, TransferProgress::Transferring);
                last_report = Instant::now();
            }
        }
        let length = body.length;
        let digest = body.finish()?;
        self.report_progress(service, length, TransferProgress::Saving);
        output.sync_all().await.map_err(disk_error)?;
        drop(output);
        Ok((temporary, digest, length))
    }

    fn report_progress(&self, service: &TransferService, length: u64, progress: TransferProgress) {
        let mut state = self.state.lock().unwrap();
        if state.view.phase == Phase::Running {
            state.view.bytes = state.saved_bytes + length;
            state.view.progress = progress;
            state.activity = Instant::now();
            service.changed();
        }
    }
}

pub(super) struct Upload {
    pub token: String,
    /// The SHA-256 sent in a header before the body, or `None` when it follows as a trailer.
    pub digest: Option<String>,
    /// The declared Content-Length; a chunked body has none and must match the manifest size.
    pub length: Option<u64>,
    pub body: HttpBody,
}

/// Reads an upload body that must hold exactly the manifest's file length, hashing it as it
/// arrives. Its digest is checked against the header or trailer once the body ends.
struct UploadBody {
    body: HttpBody,
    expected: Option<String>,
    length: u64,
    received: u64,
    hasher: Sha256,
}

impl UploadBody {
    fn new(upload: Upload, length: u64) -> Self {
        Self {
            body: upload.body,
            expected: upload.digest,
            length,
            received: 0,
            hasher: Sha256::new(),
        }
    }

    async fn next(&mut self, cancelled: &CancellationToken) -> Result<Option<Bytes>, UploadError> {
        loop {
            let frame = tokio::select! {
                _ = cancelled.cancelled() => return Err(UploadError::NotAccepted),
                result = tokio::time::timeout(IDLE_TIMEOUT, self.body.frame()) => result.map_err(|_| UploadError::Interrupted)?,
            };
            let Some(frame) = frame else {
                return Ok(None);
            };
            let frame = match frame.map_err(|_| UploadError::Interrupted)?.into_data() {
                Ok(bytes) => {
                    self.received = self
                        .received
                        .checked_add(bytes.len() as u64)
                        .filter(|received| *received <= self.length)
                        .ok_or(UploadError::InvalidFile)?;
                    self.hasher.update(&bytes);
                    return Ok(Some(bytes));
                }
                Err(frame) => frame,
            };
            if let Ok(trailers) = frame.into_trailers() {
                if self.expected.is_none() {
                    self.expected = trailers.get(DIGEST_HEADER).and_then(parse_digest);
                }
            }
        }
    }

    /// The body's SHA-256, once it has ended at the expected length with the digest it was sent with.
    fn finish(self) -> Result<String, UploadError> {
        let digest = format!("{:x}", self.hasher.finalize());
        if self.received != self.length || self.expected.as_deref() != Some(digest.as_str()) {
            return Err(UploadError::Checksum);
        }
        Ok(digest)
    }
}

#[derive(Debug, thiserror::Error)]
pub(super) enum UploadError {
    #[error("Another file from this transfer is being processed.")]
    Busy,
    #[error("The receiver has not authorized this upload.")]
    NotAccepted,
    #[error("The file does not match the transfer manifest.")]
    InvalidFile,
    #[error("The uploaded file failed its length or SHA-256 check.")]
    Checksum,
    #[error("The file stream was interrupted.")]
    Interrupted,
    #[error("Could not save the file: {0}")]
    Disk(String),
}

fn end_receive(state: &mut ReceiveState, phase: Phase) {
    state.view.phase = phase;
    state.view.bytes = state.saved_bytes;
    state.view.current_file = None;
    state.view.progress = TransferProgress::Unreported;
    state.view.error = None;
}

fn record_upload_error(
    service: &TransferService,
    state: &mut ReceiveState,
    error: UploadError,
) -> Result<(), UploadError> {
    state.view.bytes = state.saved_bytes;
    state.view.current_file = None;
    state.view.progress = TransferProgress::Unreported;
    state.view.error = Some(error.to_string());
    service.changed();
    Err(error)
}

/// Places a transfer directly in `parent`. Top-level folders are created here to reserve their
/// names; a top-level name that is already taken gets a numbered suffix, so nothing existing is
/// overwritten. Returns the canonical folder and the saved name of each top-level entry.
fn prepare_destination(
    parent: &Path,
    manifest: &Manifest,
) -> Result<(PathBuf, HashMap<String, String>), String> {
    let parent = parent.canonicalize().map_err(|error| error.to_string())?;
    if !regular_entry(&parent)?.is_dir() {
        return Err("The receive location is not a folder.".into());
    }
    let mut names = HashMap::new();
    let mut used = HashSet::new();
    let mut created = Vec::new();
    let result = (|| {
        for entry in &manifest.entries {
            let Entry::Directory { path } = entry else {
                continue;
            };
            if path.contains('/') {
                let target = parent.join(saved_path(&names, path));
                fs::create_dir(&target)
                    .map_err(|error| format!("Could not create {path}: {error}"))?;
                continue;
            }
            let name = reserve_folder(&parent, path, &mut used)?;
            created.push(parent.join(&name));
            names.insert(path.clone(), name);
        }
        for root in &manifest.roots {
            if !names.contains_key(root) {
                let name = free_name(&parent, root, true, &mut used)?;
                names.insert(root.clone(), name);
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        for folder in created {
            let _ = fs::remove_dir_all(folder);
        }
        return Err(error);
    }
    Ok((parent, names))
}

/// The path to save an entry at, with its top-level name replaced by the reserved one.
fn saved_path(names: &HashMap<String, String>, path: &str) -> String {
    match path.split_once('/') {
        Some((root, rest)) => format!("{}/{rest}", names.get(root).map_or(root, String::as_str)),
        None => names.get(path).cloned().unwrap_or_else(|| path.to_owned()),
    }
}

/// `name`, then `name (2)`, `name (3)`…; a file keeps its extension after the number.
fn numbered(name: &str, number: u32, file: bool) -> String {
    if number == 1 {
        return name.to_owned();
    }
    match name.rfind('.').filter(|dot| file && *dot > 0) {
        Some(dot) => format!("{} ({number}){}", &name[..dot], &name[dot..]),
        None => format!("{name} ({number})"),
    }
}

const MAX_NAME_ATTEMPTS: u32 = 1000;

fn candidates<'a>(
    name: &'a str,
    file: bool,
    used: &'a HashSet<String>,
) -> impl Iterator<Item = String> + 'a {
    (1..=MAX_NAME_ATTEMPTS)
        .map(move |number| numbered(name, number, file))
        .filter(move |candidate| {
            !used.contains(&candidate.to_lowercase()) && validate_name(candidate).is_ok()
        })
}

fn reserve_folder(parent: &Path, name: &str, used: &mut HashSet<String>) -> Result<String, String> {
    for candidate in candidates(name, false, used).collect::<Vec<_>>() {
        match fs::create_dir(parent.join(&candidate)) {
            Ok(()) => {
                used.insert(candidate.to_lowercase());
                return Ok(candidate);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Could not create {candidate}: {error}")),
        }
    }
    Err(format!("No free name is left for {name}."))
}

fn free_name(
    parent: &Path,
    name: &str,
    file: bool,
    used: &mut HashSet<String>,
) -> Result<String, String> {
    for candidate in candidates(name, file, used).collect::<Vec<_>>() {
        match fs::symlink_metadata(parent.join(&candidate)) {
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                used.insert(candidate.to_lowercase());
                return Ok(candidate);
            }
            Err(error) => return Err(format!("Could not check {candidate}: {error}")),
        }
    }
    Err(format!("No free name is left for {name}."))
}

/// Saves a received file without overwriting. A top-level file whose name was taken after the
/// transfer was accepted moves to the next free name instead of failing.
fn commit_file(
    names: &mut HashMap<String, String>,
    path: &str,
    folder: &Path,
    target: &Path,
    temporary: tempfile::TempPath,
    top_level: bool,
) -> Result<(), String> {
    let mut temporary = temporary;
    let mut target = target.to_path_buf();
    for _ in 0..MAX_NAME_ATTEMPTS {
        match temporary.persist_noclobber(&target) {
            Ok(()) => return Ok(()),
            Err(error) if top_level && error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                temporary = error.path;
                let mut used = names.values().map(|name| name.to_lowercase()).collect();
                let name = free_name(folder, path, true, &mut used)?;
                target = folder.join(&name);
                names.insert(path.to_owned(), name);
            }
            Err(error) => return Err(error.error.to_string()),
        }
    }
    Err(format!("No free name is left for {path}."))
}

fn disk_error(error: std::io::Error) -> UploadError {
    UploadError::Disk(error.to_string())
}
