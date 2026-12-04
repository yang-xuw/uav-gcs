use super::{timestamp_ms, TransferService};
use serde::Serialize;
use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(200);

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum DownloadPhase {
    Sending,
    Sent,
    Interrupted,
    Cancelled,
    Failed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadView {
    pub id: u64,
    pub name: String,
    pub address: Ipv4Addr,
    pub started_at_ms: u64,
    pub phase: DownloadPhase,
    pub bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<&'static str>,
}

struct Progress {
    view: DownloadView,
    body_finished: bool,
    last_report: Instant,
}

pub(super) struct BrowserDownload {
    progress: Mutex<Progress>,
    stop: CancellationToken,
    notify: Arc<Notify>,
}

impl BrowserDownload {
    pub fn new(
        id: u64,
        name: String,
        address: Ipv4Addr,
        total_bytes: Option<u64>,
        stop: CancellationToken,
        notify: Arc<Notify>,
    ) -> Self {
        let view = DownloadView {
            id,
            name,
            address,
            total_bytes,
            started_at_ms: timestamp_ms(SystemTime::now()).unwrap_or_default(),
            phase: DownloadPhase::Sending,
            bytes: 0,
            error: None,
        };
        Self {
            progress: Mutex::new(Progress {
                view,
                body_finished: false,
                last_report: Instant::now(),
            }),
            stop,
            notify,
        }
    }

    pub fn view(&self) -> DownloadView {
        self.progress.lock().unwrap().view.clone()
    }

    pub fn active(&self) -> bool {
        self.progress.lock().unwrap().view.phase == DownloadPhase::Sending
    }

    pub fn write(&self, bytes: usize) {
        let mut progress = self.progress.lock().unwrap();
        progress.view.bytes += bytes as u64;
        if progress.last_report.elapsed() >= PROGRESS_INTERVAL {
            progress.last_report = Instant::now();
            self.notify.notify_one();
        }
    }

    pub fn finish_body(&self) {
        self.progress.lock().unwrap().body_finished = true;
    }

    pub fn fail_body(&self, message: &'static str) {
        self.progress.lock().unwrap().view.error = Some(message);
    }

    fn finish(&self, connection_finished: bool) {
        let mut progress = self.progress.lock().unwrap();
        if progress.view.phase != DownloadPhase::Sending {
            return;
        }
        // Hyper can finish a fixed-length body without polling for EOF.
        let complete = progress
            .view
            .total_bytes
            .map_or(progress.body_finished, |total| progress.view.bytes == total);
        progress.view.phase = if connection_finished && complete && progress.view.error.is_none() {
            DownloadPhase::Sent
        } else if self.stop.is_cancelled() {
            progress.view.error = None;
            DownloadPhase::Cancelled
        } else if progress.view.error.is_some() {
            DownloadPhase::Failed
        } else {
            DownloadPhase::Interrupted
        };
        self.notify.notify_one();
    }
}

#[derive(Default)]
pub(super) struct DownloadConnection {
    download: OnceLock<Arc<BrowserDownload>>,
    registered: Notify,
}

impl DownloadConnection {
    pub fn start(
        &self,
        service: &TransferService,
        name: String,
        address: Ipv4Addr,
        total_bytes: Option<u64>,
        stop: CancellationToken,
    ) -> Arc<BrowserDownload> {
        let download = self
            .download
            .get_or_init(|| service.record_download(name, address, total_bytes, stop));
        self.registered.notify_one();
        download.clone()
    }

    pub async fn cancelled(&self) {
        loop {
            if let Some(download) = self.download.get() {
                download.stop.cancelled().await;
                return;
            }
            self.registered.notified().await;
        }
    }

    pub fn finish(&self, connection_finished: bool) {
        if let Some(download) = self.download.get() {
            download.finish(connection_finished);
        }
    }
}

impl Drop for DownloadConnection {
    fn drop(&mut self) {
        self.finish(false);
    }
}
