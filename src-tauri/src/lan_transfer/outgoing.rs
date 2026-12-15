use super::http::{self, BODY_CHUNK, DIGEST_HEADER};
use super::manifest::{Selection, MAX_MANIFEST_BYTES};
use super::transfer::{
    Decision, Direction, Offer, Phase, TransferProgress, TransferView, PENDING_TIMEOUT,
    TRANSFER_TIMEOUT,
};
use super::{TransferService, IDLE_TIMEOUT};
use futures_util::{Stream, StreamExt};
use hyper::body::{Bytes, Frame};
use hyper::header::{HeaderMap, HeaderValue};
use hyper::{header, Method, StatusCode};
use sha2::{Digest, Sha256};
use std::io;
use std::net::SocketAddrV4;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_util::{io::ReaderStream, sync::CancellationToken};

const PROGRESS_POLL_INTERVAL: Duration = Duration::from_millis(500);
/// The first wait for the receiver's decision. Automatic reception approves within
/// milliseconds; later waits double up to `DECISION_POLL_INTERVAL`.
const FIRST_DECISION_POLL: Duration = Duration::from_millis(100);
const DECISION_POLL_INTERVAL: Duration = Duration::from_millis(600);
const FILE_CHANGED: &str = "A selected file changed while it was being sent.";

pub(super) struct Outgoing {
    pub id: String,
    target: SocketAddrV4,
    selection: Selection,
    /// Identify this computer in the offer; only conversation-capable receivers accept it.
    identify: bool,
    state: Mutex<SendState>,
    cancelled: CancellationToken,
}

struct SendState {
    view: TransferView,
    approval: Option<Approval>,
    next_index: usize,
    saved_bytes: u64,
}

#[derive(Clone)]
struct Approval {
    token: String,
    reports_progress: bool,
    trailer_digest: bool,
}

impl Outgoing {
    pub fn new(
        id: String,
        target: SocketAddrV4,
        peer: String,
        selection: Selection,
        identify: bool,
    ) -> Self {
        let mut view = TransferView::new(
            id.clone(),
            Direction::Outgoing,
            peer,
            target.to_string(),
            &selection.manifest,
        );
        view.phase = Phase::Connecting;
        Self {
            id,
            target,
            selection,
            identify,
            state: Mutex::new(SendState {
                view,
                approval: None,
                next_index: 0,
                saved_bytes: 0,
            }),
            cancelled: CancellationToken::new(),
        }
    }

    pub fn view(&self) -> TransferView {
        self.state.lock().unwrap().view.clone()
    }

    pub fn source_paths(&self) -> &[PathBuf] {
        &self.selection.source_paths
    }

    pub fn active(&self) -> bool {
        self.state.lock().unwrap().view.phase.active()
    }

    pub fn start(self: &Arc<Self>, service: &Arc<TransferService>) {
        let job = self.clone();
        let service = service.clone();
        tokio::spawn(async move {
            let result = tokio::select! {
                biased;
                _ = job.cancelled.cancelled() => Err(End::phase(Phase::Cancelled)),
                result = job.send(&service) => result,
            };
            if let Err(error) = result {
                let mut state = job.state.lock().unwrap();
                if state.view.phase != Phase::Cancelled {
                    state.view.phase = error.phase;
                    state.view.retry = error.retry;
                    state.view.error = error.message;
                    state.view.current_file = None;
                    state.view.bytes = state.saved_bytes;
                    state.view.progress = TransferProgress::Unreported;
                }
            } else {
                let mut state = job.state.lock().unwrap();
                if state.view.phase != Phase::Cancelled {
                    state.view.phase = Phase::Complete;
                }
            }
            service.changed();
        });
    }

    pub fn retry(self: &Arc<Self>, service: &Arc<TransferService>) -> Result<(), String> {
        {
            let mut state = self.state.lock().unwrap();
            if !state.view.retry
                || state.view.phase != Phase::Failed
                || self.cancelled.is_cancelled()
            {
                return Err("This transfer cannot be retried.".into());
            }
            state.view.phase = Phase::Connecting;
            state.view.error = None;
            state.view.retry = false;
        }
        service.changed();
        self.start(service);
        Ok(())
    }

    pub fn cancel(&self) -> bool {
        let mut state = self.state.lock().unwrap();
        if !state.view.phase.active() && !state.view.retry {
            return false;
        }
        self.cancelled.cancel();
        state.view.phase = Phase::Cancelled;
        state.view.retry = false;
        state.view.error = None;
        state.view.current_file = None;
        state.view.bytes = state.saved_bytes;
        state.view.progress = TransferProgress::Unreported;
        true
    }

    pub async fn notify_receiver(&self) {
        let request = http::request(self.target, Method::DELETE, &self.offer_path())
            .body(http::bytes_body(""))
            .expect("valid cancellation request");
        let _ = http::short_call(self.target, request).await;
    }

    async fn send(self: &Arc<Self>, service: &Arc<TransferService>) -> Result<(), End> {
        self.check_network(service)?;
        let existing_approval = self.state.lock().unwrap().approval.clone();
        let approval = match existing_approval {
            Some(approval) => approval,
            None => match self.wait_for_acceptance(service).await? {
                Some(approval) => {
                    self.state.lock().unwrap().approval = Some(approval.clone());
                    approval
                }
                None => return Ok(()),
            },
        };
        let initial_progress = if approval.reports_progress {
            TransferProgress::Transferring
        } else {
            TransferProgress::Unreported
        };
        let start = self.state.lock().unwrap().next_index;
        for (index, entry) in self
            .selection
            .manifest
            .entries
            .iter()
            .enumerate()
            .skip(start)
        {
            let Some(length) = entry.size() else {
                continue;
            };
            {
                let mut state = self.state.lock().unwrap();
                if state.view.phase == Phase::Cancelled {
                    return Err(End::phase(Phase::Cancelled));
                }
                state.view.phase = Phase::Running;
                state.view.current_file = Some(entry.path().to_owned());
                state.view.progress = initial_progress;
            }
            service.changed();
            self.send_file(service, index, length, &approval).await?;
            let mut state = self.state.lock().unwrap();
            state.next_index = index + 1;
            state.saved_bytes += length;
            state.view.bytes = state.saved_bytes;
            state.view.files_done += 1;
            state.view.current_file = None;
            state.view.progress = initial_progress;
            service.changed();
        }
        Ok(())
    }

    async fn wait_for_acceptance(
        &self,
        service: &TransferService,
    ) -> Result<Option<Approval>, End> {
        let offer = Offer {
            id: self.id.clone(),
            sender: service.name.clone(),
            entries: self.selection.manifest.entries.clone(),
            sender_id: self.identify.then(|| service.id.clone()),
            reply_port: if self.identify {
                service.listener_port()
            } else {
                None
            },
        };
        let body =
            serde_json::to_vec(&offer).map_err(|error| End::failed(error.to_string(), false))?;
        if body.len() > MAX_MANIFEST_BYTES {
            return Err(End::failed(
                "The selected file list is too large.".into(),
                false,
            ));
        }
        let request = http::request(self.target, Method::POST, "/v1/offers")
            .header(header::CONTENT_TYPE, "application/json")
            .body(http::bytes_body(body))
            .expect("valid offer request");
        let reply = http::short_call(self.target, request)
            .await
            .map_err(End::transport)?;
        check_reply(reply)?;
        {
            let mut state = self.state.lock().unwrap();
            if state.view.phase == Phase::Cancelled {
                return Err(End::phase(Phase::Cancelled));
            }
            state.view.phase = Phase::Pending;
        }
        service.changed();
        let deadline = Instant::now() + PENDING_TIMEOUT + Duration::from_secs(10);
        let mut poll = FIRST_DECISION_POLL;
        loop {
            self.check_network(service)?;
            let decision = self.receiver_decision().await?;
            match decision.phase {
                Phase::Pending if Instant::now() < deadline => {
                    tokio::time::sleep(poll).await;
                    poll = (poll * 2).min(DECISION_POLL_INTERVAL);
                }
                Phase::Pending => return Err(End::phase(Phase::Expired)),
                Phase::Running => {
                    let token = decision.token.ok_or_else(|| {
                        End::failed("The receiver did not authorize the transfer.".into(), false)
                    })?;
                    return Ok(Some(Approval {
                        token,
                        reports_progress: decision.received_bytes.is_some(),
                        trailer_digest: decision.trailer_digest,
                    }));
                }
                Phase::Complete if self.selection.manifest.file_count == 0 => return Ok(None),
                Phase::Rejected | Phase::Cancelled | Phase::Expired => {
                    return Err(End::phase(decision.phase))
                }
                _ => {
                    return Err(End::failed(
                        "The receiver returned an unexpected transfer state.".into(),
                        false,
                    ))
                }
            }
        }
    }

    async fn receiver_decision(&self) -> Result<Decision, End> {
        let request = http::request(self.target, Method::GET, &self.offer_path())
            .body(http::bytes_body(""))
            .expect("valid status request");
        let reply = http::short_call(self.target, request)
            .await
            .map_err(End::transport)?;
        let reply = check_reply(reply)?;
        serde_json::from_slice(&reply.body)
            .map_err(|_| End::failed("The receiver returned an invalid response.".into(), false))
    }

    async fn send_file(
        self: &Arc<Self>,
        service: &TransferService,
        index: usize,
        length: u64,
        approval: &Approval,
    ) -> Result<(), End> {
        let job = self.clone();
        let file = tokio::task::spawn_blocking(move || job.selection.open(index))
            .await
            .map_err(|error| End::transport(error.to_string()))?
            .map_err(|error| End::failed(error, true))?;
        let mut file = tokio::fs::File::from_std(file);
        let queued_bytes = Arc::new(AtomicU64::new(0));
        let failure = Arc::new(Mutex::new(None));
        let path = format!("{}/files/{index}", self.offer_path());
        let request = http::request(self.target, Method::PUT, &path)
            .header(header::AUTHORIZATION, format!("Bearer {}", approval.token));
        let request = if approval.trailer_digest {
            self.check_network(service)?;
            let stream = HashedFile::new(file, length, queued_bytes.clone())
                .await
                .map_err(|error| End::failed(error.to_string(), true))?
                .stream();
            let failure = failure.clone();
            let stream = stream.inspect(move |frame| {
                if let Err(error) = frame {
                    *failure.lock().unwrap() = Some(error.to_string());
                }
            });
            request
                .header(header::TRAILER, DIGEST_HEADER)
                .body(http::frame_body(stream))
        } else {
            let digest = checksum(&mut file, length).await?;
            self.check_network(service)?;
            let queued = queued_bytes.clone();
            let stream =
                ReaderStream::with_capacity(file.take(length), BODY_CHUNK).inspect(move |chunk| {
                    if let Ok(bytes) = chunk {
                        queued.fetch_add(bytes.len() as u64, Ordering::Relaxed);
                    }
                });
            request
                .header(header::CONTENT_LENGTH, length)
                .header(DIGEST_HEADER, digest)
                .body(http::stream_body(stream))
        }
        .expect("valid upload request");
        let reply = tokio::select! {
            biased;
            // A file read failure ends the upload; report it rather than the aborted request.
            result = http::call(self.target, request) => result.map_err(|error| {
                End::transport(failure.lock().unwrap().take().unwrap_or(error))
            })?,
            end = self.watch_upload(service, length, &queued_bytes, approval.reports_progress) => return Err(end),
        };
        if reply.code == StatusCode::NO_CONTENT {
            return Ok(());
        }
        if reply.code == StatusCode::FORBIDDEN {
            if let Ok(decision) = self.receiver_decision().await {
                if matches!(decision.phase, Phase::Cancelled | Phase::Expired) {
                    return Err(End::phase(decision.phase));
                }
            }
        }
        check_reply(reply)?;
        Err(End::failed(
            "The receiver did not confirm saving the file.".into(),
            true,
        ))
    }

    async fn watch_upload(
        &self,
        service: &TransferService,
        length: u64,
        queued_bytes: &AtomicU64,
        reports_progress: bool,
    ) -> End {
        let saved_bytes = self.state.lock().unwrap().saved_bytes;
        let file_end = saved_bytes + length;
        let mut activity = UploadActivity::new(Instant::now(), reports_progress);
        let mut interval = tokio::time::interval_at(
            tokio::time::Instant::now() + PROGRESS_POLL_INTERVAL,
            PROGRESS_POLL_INTERVAL,
        );
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let received_bytes = match self.receiver_decision().await {
                Ok(decision) if matches!(decision.phase, Phase::Cancelled | Phase::Expired) => {
                    return End::phase(decision.phase);
                }
                Ok(decision) => decision
                    .received_bytes
                    .filter(|bytes| (saved_bytes..=file_end).contains(bytes))
                    .map(|bytes| bytes - saved_bytes),
                Err(_) => None,
            };
            let now = Instant::now();
            activity.observe(queued_bytes.load(Ordering::Relaxed), received_bytes, now);
            let progress = activity.progress(length);
            let bytes = saved_bytes + activity.received_bytes.unwrap_or_default();
            let mut state = self.state.lock().unwrap();
            if state.view.phase == Phase::Running
                && (state.view.bytes != bytes || state.view.progress != progress)
            {
                state.view.bytes = bytes;
                state.view.progress = progress;
                service.changed();
            }
            if let Some(message) = activity.timeout(progress, now) {
                return End::transport(message.into());
            }
        }
    }

    fn offer_path(&self) -> String {
        format!("/v1/offers/{}", self.id)
    }

    fn check_network(&self, service: &TransferService) -> Result<(), End> {
        if service.can_connect(self.target) {
            Ok(())
        } else {
            Err(End::transport(
                "The receiver is no longer on a directly connected network.".into(),
            ))
        }
    }
}

/// Streams a file's bytes and then their SHA-256 as the digest trailer, so the file is read once.
/// The trailer is withheld, failing the upload, if the file ends early or its length or
/// modification time changed while it was read.
struct HashedFile {
    file: tokio::io::Take<tokio::fs::File>,
    hasher: Sha256,
    done: bool,
    remaining: u64,
    version: (u64, Option<SystemTime>),
    queued: Arc<AtomicU64>,
}

impl HashedFile {
    async fn new(file: tokio::fs::File, length: u64, queued: Arc<AtomicU64>) -> io::Result<Self> {
        let version = file_version(&file).await?;
        Ok(Self {
            file: file.take(length),
            hasher: Sha256::new(),
            done: false,
            remaining: length,
            version,
            queued,
        })
    }

    fn stream(self) -> impl Stream<Item = io::Result<Frame<Bytes>>> + Send + 'static {
        futures_util::stream::unfold(self, |mut file| async move {
            let frame = file.next_frame().await?;
            Some((frame, file))
        })
    }

    async fn next_frame(&mut self) -> Option<io::Result<Frame<Bytes>>> {
        if self.done {
            return None;
        }
        let result = if self.remaining > 0 {
            self.read().await
        } else {
            self.done = true;
            self.trailer().await
        };
        self.done |= result.is_err();
        Some(result)
    }

    async fn read(&mut self) -> io::Result<Frame<Bytes>> {
        let mut chunk = vec![0; BODY_CHUNK];
        let size = self.file.read(&mut chunk).await?;
        if size == 0 {
            return Err(io::Error::other(FILE_CHANGED));
        }
        chunk.truncate(size);
        self.remaining -= size as u64;
        self.queued.fetch_add(size as u64, Ordering::Relaxed);
        self.hasher.update(&chunk);
        Ok(Frame::data(chunk.into()))
    }

    async fn trailer(&mut self) -> io::Result<Frame<Bytes>> {
        if file_version(self.file.get_ref()).await? != self.version {
            return Err(io::Error::other(FILE_CHANGED));
        }
        let digest = format!("{:x}", std::mem::take(&mut self.hasher).finalize());
        let mut trailers = HeaderMap::new();
        trailers.insert(
            DIGEST_HEADER,
            HeaderValue::from_str(&digest).expect("hexadecimal digest"),
        );
        Ok(Frame::trailers(trailers))
    }
}

async fn file_version(file: &tokio::fs::File) -> io::Result<(u64, Option<SystemTime>)> {
    let metadata = file.metadata().await?;
    Ok((metadata.len(), metadata.modified().ok()))
}

async fn checksum(file: &mut tokio::fs::File, expected: u64) -> Result<String, End> {
    let mut digest = Sha256::new();
    let mut bytes = vec![0; BODY_CHUNK];
    let mut length = 0;
    loop {
        let size = file
            .read(&mut bytes)
            .await
            .map_err(|error| End::transport(error.to_string()))?;
        if size == 0 {
            break;
        }
        length += size as u64;
        if length > expected {
            break;
        }
        digest.update(&bytes[..size]);
    }
    if length != expected {
        return Err(End::failed("A selected file changed size.".into(), true));
    }
    file.seek(SeekFrom::Start(0))
        .await
        .map_err(|error| End::transport(error.to_string()))?;
    Ok(format!("{:x}", digest.finalize()))
}

struct UploadActivity {
    queued_bytes: u64,
    received_bytes: Option<u64>,
    last_progress: Instant,
}

impl UploadActivity {
    fn new(now: Instant, reports_progress: bool) -> Self {
        Self {
            queued_bytes: 0,
            received_bytes: reports_progress.then_some(0),
            last_progress: now,
        }
    }

    fn observe(&mut self, queued_bytes: u64, received_bytes: Option<u64>, now: Instant) {
        let received_bytes = self.received_bytes.max(received_bytes);
        if queued_bytes > self.queued_bytes
            || received_bytes.unwrap_or_default() > self.received_bytes.unwrap_or_default()
        {
            self.last_progress = now;
        }
        self.queued_bytes = queued_bytes;
        self.received_bytes = received_bytes;
    }

    fn progress(&self, length: u64) -> TransferProgress {
        // Older receivers omit the byte count. Track the HTTP body only for timeouts.
        if self.received_bytes.unwrap_or(self.queued_bytes) == length {
            TransferProgress::Saving
        } else if self.received_bytes.is_some() {
            TransferProgress::Transferring
        } else {
            TransferProgress::Unreported
        }
    }

    fn timeout(&self, progress: TransferProgress, now: Instant) -> Option<&'static str> {
        let elapsed = now.duration_since(self.last_progress);
        if progress == TransferProgress::Saving {
            (elapsed >= TRANSFER_TIMEOUT)
                .then_some("The receiver did not confirm saving the file in time.")
        } else {
            (elapsed >= IDLE_TIMEOUT).then_some("The upload stopped responding.")
        }
    }
}

fn check_reply(reply: http::Reply) -> Result<http::Reply, End> {
    if reply.code.is_success() {
        return Ok(reply);
    }
    let retry = reply.code.is_server_error()
        || matches!(
            reply.code,
            StatusCode::CONFLICT
                | StatusCode::REQUEST_TIMEOUT
                | StatusCode::UNPROCESSABLE_ENTITY
                | StatusCode::TOO_MANY_REQUESTS
        );
    let message = if reply.body.is_empty() {
        format!("The receiver returned HTTP {}.", reply.code.as_u16())
    } else {
        String::from_utf8_lossy(&reply.body).into_owned()
    };
    Err(End::failed(message, retry))
}

struct End {
    phase: Phase,
    message: Option<String>,
    retry: bool,
}

impl End {
    fn phase(phase: Phase) -> Self {
        Self {
            phase,
            message: None,
            retry: false,
        }
    }
    fn failed(message: String, retry: bool) -> Self {
        Self {
            phase: Phase::Failed,
            message: Some(message),
            retry,
        }
    }
    fn transport(message: String) -> Self {
        Self::failed(message, true)
    }
}

#[cfg(test)]
#[path = "../../../test/rust/lan_transfer/outgoing.rs"]
mod tests;
