mod browser_download;
mod chat;
pub(crate) mod commands;
mod discovery;
mod http;
mod instance;
mod manifest;
mod outgoing;
mod share;
mod transfer;

use browser_download::{BrowserDownload, DownloadView};
use chat::{ChatState, ContactView, OutgoingLink};
use discovery::{Device, Discovery, Interface};
use hyper::StatusCode;
use manifest::{Manifest, Selection};
use outgoing::Outgoing;
use serde::Serialize;
use share::{Share, ShareView};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::Write as _;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use transfer::{Incoming, Offer, Phase, TransferView};

const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_INCOMING: usize = 16;
const MAX_INCOMING_PER_PEER: usize = 3;
const MAX_OUTGOING: usize = 8;
const HISTORY_LIMIT: usize = 32;

/// Where LAN Transfer keeps its files under `Documents/uav-gcs/lan`.
#[derive(Clone)]
pub(crate) struct Folders {
    /// The `lan` folder itself. Every process on this computer saves received files under its
    /// `received/` folder; saves reserve names atomically and never overwrite.
    root: PathBuf,
    /// This process's contacts and history: `lan` for the first process, `lan/instances/N` for
    /// another. Processes never share these files.
    records: PathBuf,
}

impl Folders {
    pub(crate) fn new(root: PathBuf, records: PathBuf) -> Self {
        Self { root, records }
    }
}

pub(crate) struct TransferService {
    /// Stable across restarts, so conversations stay attached to the same computer.
    id: String,
    name: String,
    preference: Option<PathBuf>,
    /// Contacts, conversation history and received files.
    folders: Option<Folders>,
    closed: CancellationToken,
    notify: Arc<Notify>,
    /// Wakes the task that records transfer ends into conversations.
    history: Notify,
    lifecycle: tokio::sync::Mutex<()>,
    state: Mutex<ServiceState>,
}

struct ServiceState {
    receiving: bool,
    listener: Option<Listener>,
    interfaces: Vec<Interface>,
    discovery: Option<Discovery>,
    devices: BTreeMap<String, Device>,
    incoming: Vec<Arc<Incoming>>,
    outgoing: Vec<Arc<Outgoing>>,
    browser_downloads: Vec<Arc<BrowserDownload>>,
    next_download_id: u64,
    share: Option<Arc<Share>>,
    share_revision: u64,
    browser_stop: CancellationToken,
    listener_error: Option<String>,
    discovery_error: Option<String>,
    chat: ChatState,
}

struct Listener {
    port: u16,
    stop: CancellationToken,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    name: String,
    receiving: bool,
    port: Option<u16>,
    interfaces: Vec<Interface>,
    contacts: Vec<ContactView>,
    transfers: Vec<TransferView>,
    browser_downloads: Vec<DownloadView>,
    share: Option<ShareView>,
    share_revision: u64,
    listener_error: Option<String>,
    discovery_error: Option<String>,
    records_dir: Option<PathBuf>,
    records_error: Option<String>,
}

impl TransferService {
    fn new(
        id: String,
        name: String,
        preference: Option<PathBuf>,
        folders: Option<Folders>,
    ) -> Arc<Self> {
        Arc::new(Self {
            id,
            name,
            preference,
            folders,
            closed: CancellationToken::new(),
            notify: Arc::new(Notify::new()),
            history: Notify::new(),
            lifecycle: tokio::sync::Mutex::new(()),
            state: Mutex::new(ServiceState {
                receiving: true,
                listener: None,
                interfaces: Vec::new(),
                discovery: None,
                devices: BTreeMap::new(),
                incoming: Vec::new(),
                outgoing: Vec::new(),
                browser_downloads: Vec::new(),
                next_download_id: 0,
                share: None,
                share_revision: 0,
                browser_stop: CancellationToken::new(),
                listener_error: None,
                discovery_error: None,
                chat: ChatState::default(),
            }),
        })
    }

    fn changed(&self) {
        self.notify.notify_one();
        self.history.notify_one();
    }

    /// Discovered devices reachable on a directly connected network, keeping only such addresses.
    fn local_devices(&self, state: &ServiceState) -> Vec<Device> {
        state
            .devices
            .values()
            .filter_map(|device| {
                let addresses = device
                    .addresses
                    .iter()
                    .copied()
                    .filter(|address| is_local_target(*address.ip(), &state.interfaces))
                    .collect::<Vec<_>>();
                (!addresses.is_empty()).then(|| Device {
                    addresses,
                    ..device.clone()
                })
            })
            .collect()
    }

    fn status(&self) -> Status {
        let state = self.state.lock().unwrap();
        let devices = self.local_devices(&state);
        let contacts = self.contact_views(&state, &devices);
        let transfers = state
            .incoming
            .iter()
            .rev()
            .map(|job| job.view())
            .chain(state.outgoing.iter().rev().map(|job| job.view()))
            .collect();
        Status {
            name: self.name.clone(),
            receiving: state.receiving,
            port: state.listener.as_ref().map(|listener| listener.port),
            interfaces: state.interfaces.clone(),
            contacts,
            transfers,
            browser_downloads: state
                .browser_downloads
                .iter()
                .rev()
                .map(|job| job.view())
                .collect(),
            share: state.share.as_ref().map(|share| share.view.clone()),
            share_revision: state.share_revision,
            listener_error: state.listener_error.clone(),
            discovery_error: state.discovery_error.clone(),
            records_dir: self.folders.as_ref().map(|folders| folders.root.clone()),
            records_error: state.chat.error.clone(),
        }
    }

    fn permits(&self, local: Ipv4Addr, peer: Ipv4Addr) -> bool {
        if local.is_loopback() {
            return peer.is_loopback();
        }
        discovery::valid_address(peer)
            && self
                .state
                .lock()
                .unwrap()
                .interfaces
                .iter()
                .any(|interface| interface.ip == local && interface.contains(peer))
    }

    fn can_connect(&self, target: SocketAddrV4) -> bool {
        target.port() != 0 && is_local_target(*target.ip(), &self.state.lock().unwrap().interfaces)
    }

    fn update_device(&self, fullname: String, device: Option<Device>) {
        let mut state = self.state.lock().unwrap();
        let changed = if let Some(device) = device {
            if state.devices.get(&fullname) == Some(&device) {
                return;
            }
            state.devices.insert(fullname, device);
            true
        } else {
            state.devices.remove(&fullname).is_some()
        };
        if changed {
            self.changed();
        }
    }

    fn receiving(&self) -> bool {
        self.state.lock().unwrap().receiving && !self.closed.is_cancelled()
    }

    fn submit_offer(
        self: &Arc<Self>,
        peer: Ipv4Addr,
        offer: Offer,
    ) -> Result<(), (StatusCode, String)> {
        if !valid_id(&offer.id)
            || !valid_device_name(&offer.sender)
            || offer
                .sender_id
                .as_ref()
                .is_some_and(|id| !valid_id(id) || *id == self.id)
        {
            return Err((
                StatusCode::BAD_REQUEST,
                "Invalid transfer ID or device name.".into(),
            ));
        }
        let mut state = self.state.lock().unwrap();
        if !state.receiving || self.closed.is_cancelled() {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                "This device has disabled receiving.".into(),
            ));
        }
        if let Some(existing) = state.incoming.iter().find(|job| job.id == offer.id) {
            return if existing.matches_offer(&offer, peer) {
                Ok(())
            } else {
                Err((StatusCode::CONFLICT, "This transfer ID is in use.".into()))
            };
        }
        let mut incoming = 0;
        let mut from_peer = 0;
        for job in state.incoming.iter().filter(|job| job.active()) {
            incoming += 1;
            if job.peer == peer {
                from_peer += 1;
            }
        }
        if incoming >= MAX_INCOMING || from_peer >= MAX_INCOMING_PER_PEER {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                "The receiver has too many requests. Try again later.".into(),
            ));
        }
        let manifest =
            Manifest::validate(offer.entries).map_err(|error| (StatusCode::BAD_REQUEST, error))?;
        Self::record_finished(&mut state);
        prune_history(&mut state.incoming, |job| job.active());
        let job = Arc::new(Incoming::new(offer.id, peer, offer.sender, manifest));
        state.incoming.push(job.clone());
        let automatic = self.link_incoming(
            &mut state,
            &job,
            offer.sender_id.as_deref(),
            offer.reply_port,
        );
        drop(state);
        if let Some(folder) = automatic {
            self.auto_receive(job, folder);
        }
        self.changed();
        Ok(())
    }

    fn incoming(&self, id: &str) -> Option<Arc<Incoming>> {
        self.state
            .lock()
            .unwrap()
            .incoming
            .iter()
            .find(|job| job.id == id)
            .cloned()
    }

    async fn send(
        self: &Arc<Self>,
        target: SocketAddrV4,
        peer: Option<String>,
        paths: Vec<PathBuf>,
        link: Option<OutgoingLink>,
    ) -> Result<(), String> {
        if !self.can_connect(target) {
            return Err("Enter an IPv4 address and port on a directly connected network.".into());
        }
        let selection = scan(paths).await?;
        let name = peer
            .filter(|value| valid_device_name(value))
            .unwrap_or_else(|| target.to_string());
        let identify = link.as_ref().is_some_and(|link| link.identify);
        let job = Arc::new(Outgoing::new(
            random_id()?,
            target,
            name,
            selection,
            identify,
        ));
        {
            let mut state = self.state.lock().unwrap();
            if state.outgoing.iter().filter(|job| job.active()).count() >= MAX_OUTGOING
                || self.closed.is_cancelled()
            {
                return Err("Too many transfers are active.".into());
            }
            Self::record_finished(&mut state);
            prune_history(&mut state.outgoing, |job| job.active());
            state.outgoing.push(job.clone());
            if let Some(link) = link {
                Self::link_outgoing(&mut state, &link.contact, &job.view(), job.source_paths());
            }
        }
        self.changed();
        job.start(self);
        Ok(())
    }

    fn outgoing(&self, id: &str) -> Option<Arc<Outgoing>> {
        self.state
            .lock()
            .unwrap()
            .outgoing
            .iter()
            .find(|job| job.id == id)
            .cloned()
    }

    async fn retry(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let state = self.state.lock().unwrap();
        if state.outgoing.iter().filter(|job| job.active()).count() >= MAX_OUTGOING {
            return Err("Too many transfers are active.".into());
        }
        state
            .outgoing
            .iter()
            .find(|job| job.id == id)
            .ok_or("This transfer has ended.")?
            .retry(self)
    }

    async fn share(
        self: &Arc<Self>,
        address: Ipv4Addr,
        paths: Vec<PathBuf>,
        revision: u64,
    ) -> Result<(), String> {
        {
            let mut state = self.state.lock().unwrap();
            if revision <= state.share_revision {
                return Ok(());
            }
            state.share_revision = revision;
            state.share.take();
        }
        self.changed();
        let selection = scan(paths).await?;
        let _lifecycle = self.lifecycle.lock().await;
        if self.state.lock().unwrap().share_revision != revision {
            return Ok(());
        }
        if !self
            .state
            .lock()
            .unwrap()
            .interfaces
            .iter()
            .any(|interface| interface.ip == address)
        {
            return Err("Choose a LAN address on this computer.".into());
        }
        let port = self.ensure_listener().await?;
        let mut state = self.state.lock().unwrap();
        if state.share_revision == revision && !self.closed.is_cancelled() {
            let share = Share::new(
                SocketAddrV4::new(address, port),
                selection,
                revision,
                state.browser_stop.child_token(),
            )?;
            state.share = Some(Arc::new(share));
            self.changed();
        }
        Ok(())
    }

    fn record_download(
        &self,
        name: String,
        address: Ipv4Addr,
        total_bytes: Option<u64>,
        stop: CancellationToken,
    ) -> Arc<BrowserDownload> {
        let mut state = self.state.lock().unwrap();
        state.next_download_id += 1;
        let job = Arc::new(BrowserDownload::new(
            state.next_download_id,
            name,
            address,
            total_bytes,
            stop,
            self.notify.clone(),
        ));
        prune_history(&mut state.browser_downloads, |job| job.active());
        state.browser_downloads.push(job.clone());
        self.changed();
        job
    }

    fn download(&self, token: &str, local: Ipv4Addr) -> Option<Arc<Share>> {
        self.state
            .lock()
            .unwrap()
            .share
            .as_ref()
            .filter(|share| {
                !share.expired()
                    && share.address.ip() == &local
                    && bool::from(token.as_bytes().ct_eq(share.token.as_bytes()))
            })
            .cloned()
    }

    async fn stop_share(self: &Arc<Self>, revision: u64, cancel_downloads: bool) {
        let _lifecycle = self.lifecycle.lock().await;
        {
            let mut state = self.state.lock().unwrap();
            if revision <= state.share_revision {
                return;
            }
            state.share_revision = revision;
            state.share.take();
            if cancel_downloads {
                state.browser_stop.cancel();
                state.browser_stop = CancellationToken::new();
            }
        }
        self.reconcile().await;
        self.changed();
    }

    async fn set_receiving(self: &Arc<Self>, enabled: bool) -> Result<(), String> {
        let _lifecycle = self.lifecycle.lock().await;
        {
            let mut state = self.state.lock().unwrap();
            state.receiving = enabled;
            if !enabled {
                for item in &state.incoming {
                    item.cancel(Phase::Cancelled);
                }
            }
        }
        self.reconcile().await;
        self.changed();
        if let Some(path) = self.preference.clone() {
            tokio::task::spawn_blocking(move || write_preference(path, enabled))
                .await
                .map_err(|error| error.to_string())??;
        }
        Ok(())
    }

    async fn ensure_listener(self: &Arc<Self>) -> Result<u16, String> {
        if let Some(listener) = self.state.lock().unwrap().listener.as_ref() {
            return Ok(listener.port);
        }
        let socket = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0))
            .await
            .map_err(|error| format!("Could not start the LAN listener: {error}"))?;
        let port = socket
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        let stop = self.closed.child_token();
        if stop.is_cancelled() {
            return Err("LAN transfer service is stopping.".into());
        }
        self.state.lock().unwrap().listener = Some(Listener {
            port,
            stop: stop.clone(),
        });
        tokio::spawn(http::serve(socket, self.clone(), stop));
        self.changed();
        Ok(port)
    }

    async fn reconcile(self: &Arc<Self>) {
        let needed = {
            let mut state = self.state.lock().unwrap();
            if state
                .share
                .as_ref()
                .is_some_and(|share| share.expired() && !share.active_downloads())
            {
                state.share.take();
                self.changed();
            }
            state.receiving
                || state.share.is_some()
                || state.browser_downloads.iter().any(|job| job.active())
        };
        let listen_error = if needed {
            self.ensure_listener().await.err()
        } else {
            if let Some(listener) = self.state.lock().unwrap().listener.take() {
                listener.stop.cancel();
                self.changed();
            }
            None
        };
        let mut state = self.state.lock().unwrap();
        if state.listener_error != listen_error {
            state.listener_error = listen_error;
            self.changed();
        }
        let advertisement = if state.receiving && !state.interfaces.is_empty() {
            state.listener.as_ref().map(|listener| {
                (
                    listener.port,
                    state
                        .interfaces
                        .iter()
                        .map(|interface| interface.ip)
                        .collect(),
                )
            })
        } else {
            None
        };
        let discovery_error = match &mut state.discovery {
            Some(discovery) => discovery
                .advertise(&self.id, &self.name, advertisement)
                .err(),
            None if !self.closed.is_cancelled() => match Discovery::browse(self) {
                Ok(mut discovery) => {
                    let error = discovery
                        .advertise(&self.id, &self.name, advertisement)
                        .err();
                    state.discovery = Some(discovery);
                    error
                }
                Err(error) => Some(error),
            },
            None => None,
        };
        if state.discovery_error != discovery_error {
            state.discovery_error = discovery_error;
            self.changed();
        }
    }

    async fn run(self: Arc<Self>) {
        {
            let _lifecycle = self.lifecycle.lock().await;
            if let Some(path) = &self.preference {
                match tokio::fs::read_to_string(path).await {
                    Ok(value) => self.state.lock().unwrap().receiving = value.trim() != "off",
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => {
                        self.state.lock().unwrap().receiving = false;
                        log::warn!("Could not read LAN transfer preference: {error}");
                    }
                }
                self.changed();
            }
        }
        self.load_records().await;
        tokio::spawn(self.clone().record_history());
        let mut timer = tokio::time::interval(Duration::from_secs(3));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = self.closed.cancelled() => return,
                _ = timer.tick() => {},
            }
            let _lifecycle = self.lifecycle.lock().await;
            let interfaces = tokio::task::spawn_blocking(discovery::interfaces)
                .await
                .unwrap_or_default();
            {
                let mut state = self.state.lock().unwrap();
                if state.interfaces != interfaces {
                    state.interfaces = interfaces;
                    self.changed();
                }
                for job in &state.incoming {
                    if job.expire() {
                        self.changed();
                    }
                }
            }
            self.reconcile().await;
        }
    }

    pub(crate) fn shutdown(&self) {
        self.closed.cancel();
        let mut state = self.state.lock().unwrap();
        state.receiving = false;
        state.discovery.take();
        state.share.take();
        state.browser_stop.cancel();
        for job in &state.incoming {
            job.cancel(Phase::Cancelled);
        }
        for job in &state.outgoing {
            job.cancel();
        }
        Self::close_records(&mut state);
    }
}

fn prune_history<T>(history: &mut Vec<T>, active: impl Fn(&T) -> bool) {
    if history.len() >= HISTORY_LIMIT {
        if let Some(index) = history.iter().position(|job| !active(job)) {
            history.remove(index);
        }
    }
}

fn is_local_target(ip: Ipv4Addr, interfaces: &[Interface]) -> bool {
    discovery::valid_address(ip)
        && (ip.is_loopback() || interfaces.iter().any(|interface| interface.contains(ip)))
}

async fn scan(paths: Vec<PathBuf>) -> Result<Selection, String> {
    tokio::task::spawn_blocking(move || Selection::scan(paths))
        .await
        .map_err(|error| error.to_string())?
}

fn write_preference(path: PathBuf, enabled: bool) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or("Missing LAN transfer settings folder.")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    file.write_all(if enabled { b"on\n" } else { b"off\n" })
        .map_err(|error| error.to_string())?;
    file.persist(&path).map_err(|error| error.to_string())?;
    Ok(())
}

fn random_id() -> Result<String, String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|error| error.to_string())?;
    let mut id = String::with_capacity(32);
    for byte in bytes {
        let _ = write!(id, "{byte:02x}");
    }
    Ok(id)
}

fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn timestamp_ms(time: SystemTime) -> Option<u64> {
    time.duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

fn valid_device_name(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= 200 && !name.chars().any(char::is_control)
}

#[cfg(test)]
#[path = "../../../test/rust/lan_transfer/service.rs"]
mod tests;
