//! Conversations between UAV GCS computers: persistent contacts, an append-only history per
//! contact and short text messages. Transfers keep their own protocol; a conversation records
//! when they start and how they end.
use super::discovery::Device;
use super::http;
use super::manifest::{regular_entry, validate_name};
use super::transfer::{Direction, Incoming, Phase, TransferView};
use super::{
    random_id, timestamp_ms, valid_device_name, valid_id, Folders, ServiceState, TransferService,
};
use hyper::{header, Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write as _};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant, SystemTime};
use tokio::sync::oneshot;

pub(super) const MAX_MESSAGE_BODY: usize = 64 * 1024;
const MAX_MESSAGE_CHARS: usize = 10_000;
const MAX_ALIAS_CHARS: usize = 100;
const MAX_CONTACT_ADDRESSES: usize = 4;
const PREVIEW_CHARS: usize = 160;
const MESSAGE_WINDOW: Duration = Duration::from_secs(60);
const MESSAGES_PER_WINDOW: u32 = 120;
const RECENT_MESSAGE_IDS: usize = 4096;
const CONTACTS_VERSION: u32 = 1;
const CONTACTS_FILE: &str = "contacts.json";
const HISTORY_DIR: &str = "history";
const RECEIVED_DIR: &str = "received";
const FILES_ONLY: &str =
    "This computer runs an older UAV GCS that can receive files but not messages.";

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Contact {
    pub id: String,
    /// The name the device reports; `alias` is the local display override.
    pub name: String,
    #[serde(default)]
    pub alias: Option<String>,
    #[serde(default)]
    pub auto_receive: bool,
    #[serde(default)]
    pub chat: bool,
    /// Last addresses learned from the device, newest first, for networks without discovery.
    #[serde(default)]
    pub addresses: Vec<SocketAddrV4>,
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub last: Option<LastEntry>,
}

impl Contact {
    fn display_name(&self) -> &str {
        self.alias.as_deref().unwrap_or(&self.name)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum EntryKind {
    Message,
    Transfer,
}

/// Summary of the newest message or transfer, kept with the contact for the conversation list.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LastEntry {
    pub kind: EntryKind,
    pub direction: Direction,
    pub text: String,
    pub at_ms: u64,
}

#[derive(Deserialize, Serialize)]
struct ContactsFile {
    version: u32,
    contacts: Vec<Contact>,
}

/// One line of `history/<contact>.jsonl`. Records are never rewritten; later records for the
/// same message or transfer ID supersede the state of earlier ones.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum Record {
    Message {
        id: String,
        direction: Direction,
        text: String,
        at_ms: u64,
    },
    Delivery {
        id: String,
        delivered: bool,
        at_ms: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Transfer {
        id: String,
        direction: Direction,
        at_ms: u64,
        roots: Vec<String>,
        root_count: usize,
        file_count: usize,
        total_bytes: u64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        sources: Vec<PathBuf>,
    },
    TransferEnd {
        id: String,
        phase: Phase,
        at_ms: u64,
        bytes: u64,
        files_done: usize,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        destination: Option<PathBuf>,
        /// Where the transfer's first top-level entries were saved; see `TransferView::saved`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        saved: Vec<PathBuf>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
}

impl Record {
    fn preview(&self) -> Option<LastEntry> {
        let (kind, direction, text, at_ms) = match self {
            Self::Message {
                direction,
                text,
                at_ms,
                ..
            } => (EntryKind::Message, *direction, text.clone(), *at_ms),
            Self::Transfer {
                direction,
                roots,
                root_count,
                at_ms,
                ..
            } => {
                let first = roots.first().cloned().unwrap_or_default();
                let text = match root_count {
                    0 | 1 => first,
                    count => format!("{first} +{}", count - 1),
                };
                (EntryKind::Transfer, *direction, text, *at_ms)
            }
            _ => return None,
        };
        let text = text
            .chars()
            .map(|ch| if ch.is_control() { ' ' } else { ch })
            .take(PREVIEW_CHARS)
            .collect();
        Some(LastEntry {
            kind,
            direction,
            text,
            at_ms,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Delivery {
    Received,
    Sending,
    Delivered,
    Failed,
}

/// A history entry with its latest recorded state. A transfer without `phase` has no recorded
/// end: it is either still active in this process or was interrupted when UAV GCS closed.
#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum ChatEntry {
    Message {
        id: String,
        direction: Direction,
        text: String,
        at_ms: u64,
        delivery: Delivery,
        error: Option<String>,
    },
    Transfer {
        id: String,
        direction: Direction,
        at_ms: u64,
        roots: Vec<String>,
        root_count: usize,
        file_count: usize,
        total_bytes: u64,
        phase: Option<Phase>,
        bytes: u64,
        files_done: usize,
        destination: Option<PathBuf>,
        saved: Vec<PathBuf>,
        error: Option<String>,
    },
}

/// A conversation's entries for IPC; the entry types stay private to the LAN module.
#[derive(Serialize)]
#[serde(transparent)]
pub(crate) struct History(pub(super) Vec<ChatEntry>);

pub(super) fn fold(records: Vec<Record>, sending: &HashSet<String>) -> Vec<ChatEntry> {
    let outgoing_state = |id: &str, delivered: bool| {
        if delivered {
            Delivery::Delivered
        } else if sending.contains(id) {
            Delivery::Sending
        } else {
            Delivery::Failed
        }
    };
    let mut entries = Vec::new();
    let mut messages = HashMap::new();
    let mut transfers = HashMap::new();
    for record in records {
        match record {
            Record::Message {
                id,
                direction,
                text,
                at_ms,
            } => {
                if messages.contains_key(&id) {
                    continue;
                }
                let delivery = match direction {
                    Direction::Incoming => Delivery::Received,
                    Direction::Outgoing => outgoing_state(&id, false),
                };
                messages.insert(id.clone(), entries.len());
                entries.push(ChatEntry::Message {
                    id,
                    direction,
                    text,
                    at_ms,
                    delivery,
                    error: None,
                });
            }
            Record::Delivery {
                id,
                delivered,
                error: failure,
                ..
            } => {
                let Some(&index) = messages.get(&id) else {
                    continue;
                };
                if let ChatEntry::Message {
                    direction: Direction::Outgoing,
                    delivery,
                    error,
                    ..
                } = &mut entries[index]
                {
                    *delivery = outgoing_state(&id, delivered);
                    *error = if delivered { None } else { failure };
                }
            }
            Record::Transfer {
                id,
                direction,
                at_ms,
                roots,
                root_count,
                file_count,
                total_bytes,
                ..
            } => {
                if transfers.contains_key(&id) {
                    continue;
                }
                transfers.insert(id.clone(), entries.len());
                entries.push(ChatEntry::Transfer {
                    id,
                    direction,
                    at_ms,
                    roots,
                    root_count,
                    file_count,
                    total_bytes,
                    phase: None,
                    bytes: 0,
                    files_done: 0,
                    destination: None,
                    saved: Vec::new(),
                    error: None,
                });
            }
            Record::TransferEnd {
                id,
                phase: end,
                bytes: end_bytes,
                files_done: end_files,
                destination: end_destination,
                saved: end_saved,
                error: end_error,
                ..
            } => {
                let Some(&index) = transfers.get(&id) else {
                    continue;
                };
                if let ChatEntry::Transfer {
                    phase,
                    bytes,
                    files_done,
                    destination,
                    saved,
                    error,
                    ..
                } = &mut entries[index]
                {
                    *phase = Some(end);
                    *bytes = end_bytes;
                    *files_done = end_files;
                    *destination = end_destination.or(destination.take());
                    *saved = end_saved;
                    *error = end_error;
                }
            }
        }
    }
    entries
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ContactView {
    pub id: String,
    pub name: String,
    pub device_name: String,
    pub alias: Option<String>,
    pub auto_receive: bool,
    pub chat: bool,
    pub online: bool,
    /// False for a discovered device that has no history or settings yet.
    pub saved: bool,
    pub addresses: Vec<SocketAddrV4>,
    pub unread: u32,
    pub last: Option<LastEntry>,
    /// Changes whenever a history record is added, so views reload only that conversation.
    pub revision: u64,
    pub receive_dir: Option<PathBuf>,
    pub history_file: Option<PathBuf>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Identity {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub chat: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WireMessage {
    pub id: String,
    pub sender_id: String,
    pub sender: String,
    pub text: String,
    #[serde(default)]
    pub reply_port: Option<u16>,
}

/// Associates a native transfer job with a conversation until its end has been recorded.
struct Link {
    contact: String,
    recorded: Option<Phase>,
}

pub(super) struct OutgoingLink {
    pub contact: String,
    /// Include this computer's identity in the offer; only receivers that advertise
    /// conversations accept the additional fields.
    pub identify: bool,
}

enum Store {
    /// Used when the records folder is unavailable; this history ends with the process.
    Memory(HashMap<String, Vec<Record>>),
    Journal(Journal),
}

pub(super) struct ChatState {
    pub error: Option<String>,
    contacts: BTreeMap<String, Contact>,
    store: Store,
    revisions: HashMap<String, u64>,
    sending: HashSet<String>,
    links: HashMap<String, Link>,
    recent_ids: VecDeque<String>,
    recent_set: HashSet<String>,
    rates: HashMap<Ipv4Addr, (Instant, u32)>,
}

impl Default for ChatState {
    fn default() -> Self {
        Self {
            error: None,
            contacts: BTreeMap::new(),
            store: Store::Memory(HashMap::new()),
            revisions: HashMap::new(),
            sending: HashSet::new(),
            links: HashMap::new(),
            recent_ids: VecDeque::new(),
            recent_set: HashSet::new(),
            rates: HashMap::new(),
        }
    }
}

impl ChatState {
    fn append(&mut self, contact: &str, record: Record) {
        let preview = record.preview();
        match &mut self.store {
            Store::Memory(history) => history.entry(contact.to_owned()).or_default().push(record),
            Store::Journal(journal) => journal.append(contact, &record),
        }
        *self.revisions.entry(contact.to_owned()).or_default() += 1;
        let Some(preview) = preview else {
            return;
        };
        if let Some(entry) = self.contacts.get_mut(contact) {
            if preview.direction == Direction::Incoming {
                entry.unread = entry.unread.saturating_add(1);
            }
            entry.last = Some(preview);
            self.save_contacts();
        }
    }

    fn save_contacts(&self) {
        if let Store::Journal(journal) = &self.store {
            journal.save_contacts(self.contacts.values().cloned().collect());
        }
    }

    fn upsert(
        &mut self,
        id: &str,
        name: &str,
        address: Option<SocketAddrV4>,
        chat: bool,
    ) -> &mut Contact {
        let contact = self
            .contacts
            .entry(id.to_owned())
            .or_insert_with(|| Contact {
                id: id.to_owned(),
                name: name.to_owned(),
                alias: None,
                auto_receive: false,
                chat,
                addresses: Vec::new(),
                unread: 0,
                last: None,
            });
        contact.name = name.to_owned();
        contact.chat = chat;
        if let Some(address) = address {
            contact.addresses.retain(|known| *known != address);
            contact.addresses.insert(0, address);
            contact.addresses.truncate(MAX_CONTACT_ADDRESSES);
        }
        contact
    }

    /// Returns false for a message ID that was already stored during this run.
    fn remember(&mut self, id: &str) -> bool {
        if !self.recent_set.insert(id.to_owned()) {
            return false;
        }
        self.recent_ids.push_back(id.to_owned());
        if self.recent_ids.len() > RECENT_MESSAGE_IDS {
            if let Some(oldest) = self.recent_ids.pop_front() {
                self.recent_set.remove(&oldest);
            }
        }
        true
    }

    /// A fixed window per source address bounds how fast one peer can grow the history.
    fn allow(&mut self, peer: Ipv4Addr, now: Instant) -> bool {
        if self.rates.len() > 256 {
            self.rates
                .retain(|_, (start, _)| now.duration_since(*start) < MESSAGE_WINDOW);
        }
        let (start, count) = self.rates.entry(peer).or_insert((now, 0));
        if now.duration_since(*start) >= MESSAGE_WINDOW {
            *start = now;
            *count = 0;
        }
        *count += 1;
        *count <= MESSAGES_PER_WINDOW
    }

    fn close(&mut self) {
        self.store = Store::Memory(HashMap::new());
    }
}

/// Serializes every disk operation for conversations on one thread. Reads are queued behind
/// earlier appends, so a history read always includes the records added before it.
struct Journal {
    sender: mpsc::Sender<JournalOp>,
}

enum JournalOp {
    Append {
        contact: String,
        line: String,
    },
    SaveContacts(Vec<Contact>),
    Read {
        contact: String,
        reply: oneshot::Sender<Result<Vec<Record>, String>>,
    },
}

impl Journal {
    fn start(root: PathBuf, failed: impl Fn(String) + Send + 'static) -> Result<Self, String> {
        let (sender, receiver) = mpsc::channel();
        std::thread::Builder::new()
            .name("lan-records".into())
            .spawn(move || {
                for operation in receiver {
                    let result = match operation {
                        JournalOp::Append { contact, line } => append_line(&root, &contact, &line),
                        JournalOp::SaveContacts(contacts) => write_contacts(&root, contacts),
                        JournalOp::Read { contact, reply } => {
                            let _ = reply.send(read_history(&root, &contact));
                            Ok(())
                        }
                    };
                    if let Err(error) = result {
                        log::warn!("Could not save conversation records: {error}");
                        failed(error);
                    }
                }
            })
            .map_err(|error| format!("Could not start the records writer: {error}"))?;
        Ok(Self { sender })
    }

    fn append(&self, contact: &str, record: &Record) {
        let line = serde_json::to_string(record).expect("serializable history record");
        let _ = self.sender.send(JournalOp::Append {
            contact: contact.to_owned(),
            line,
        });
    }

    fn save_contacts(&self, contacts: Vec<Contact>) {
        let _ = self.sender.send(JournalOp::SaveContacts(contacts));
    }

    fn read(&self, contact: &str) -> oneshot::Receiver<Result<Vec<Record>, String>> {
        let (reply, receiver) = oneshot::channel();
        let _ = self.sender.send(JournalOp::Read {
            contact: contact.to_owned(),
            reply,
        });
        receiver
    }
}

fn history_path(root: &Path, contact: &str) -> PathBuf {
    root.join(HISTORY_DIR).join(format!("{contact}.jsonl"))
}

fn append_line(root: &Path, contact: &str, line: &str) -> Result<(), String> {
    let path = history_path(root, contact);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    // One write per record keeps a line whole if another process reads the file meanwhile.
    file.write_all(format!("{line}\n").as_bytes())
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn write_contacts(root: &Path, contacts: Vec<Contact>) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(&ContactsFile {
        version: CONTACTS_VERSION,
        contacts,
    })
    .map_err(|error| error.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(|error| error.to_string())?;
    file.write_all(&bytes).map_err(|error| error.to_string())?;
    file.persist(root.join(CONTACTS_FILE))
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn read_history(root: &Path, contact: &str) -> Result<Vec<Record>, String> {
    let path = history_path(root, contact);
    let file = match fs::File::open(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    let mut records = Vec::new();
    let mut skipped = 0;
    for line in BufReader::new(file).lines() {
        let line = line.map_err(|error| format!("{}: {error}", path.display()))?;
        if line.trim().is_empty() {
            continue;
        }
        match serde_json::from_str(&line) {
            Ok(record) => records.push(record),
            Err(_) => skipped += 1,
        }
    }
    if skipped > 0 {
        log::warn!("Skipped {skipped} unreadable records in {}", path.display());
    }
    Ok(records)
}

fn open_records(folders: &Folders) -> Result<BTreeMap<String, Contact>, String> {
    let root = &folders.records;
    for path in [root.join(HISTORY_DIR), folders.root.join(RECEIVED_DIR)] {
        fs::create_dir_all(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    }
    let path = root.join(CONTACTS_FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(error) => return Err(format!("{}: {error}", path.display())),
    };
    // Refuse to continue rather than overwrite a file this version cannot fully read.
    let file: ContactsFile = serde_json::from_slice(&bytes)
        .map_err(|error| format!("{} is not readable: {error}", path.display()))?;
    if file.version != CONTACTS_VERSION {
        return Err(format!(
            "{} uses unsupported version {}.",
            path.display(),
            file.version
        ));
    }
    Ok(file
        .contacts
        .into_iter()
        .filter(|contact| valid_contact_id(&contact.id))
        .map(|contact| (contact.id.clone(), contact))
        .collect())
}

/// Older versions use a new random ID on every launch, so their conversations follow the IP.
fn ip_contact_id(ip: Ipv4Addr) -> String {
    format!("ip-{}", ip.to_string().replace('.', "-"))
}

pub(super) fn valid_contact_id(id: &str) -> bool {
    valid_id(id)
        || id
            .strip_prefix("ip-")
            .is_some_and(|ip| ip.replace('-', ".").parse::<Ipv4Addr>().is_ok())
}

fn device_contact_id(device: &Device) -> Option<String> {
    if device.chat {
        Some(device.id.clone())
    } else {
        device
            .addresses
            .first()
            .map(|address| ip_contact_id(*address.ip()))
    }
}

/// A folder name under `received/` derived from the contact's display name.
fn folder_name(contact: &Contact) -> String {
    let name: String = contact
        .display_name()
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .take(80)
        .collect();
    let name = name.trim().trim_end_matches(['.', ' ']).to_owned();
    if validate_name(&name).is_ok() {
        name
    } else {
        contact.id.clone()
    }
}

fn now_ms() -> u64 {
    timestamp_ms(SystemTime::now()).unwrap_or_default()
}

fn validate_text(text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("Enter a message.".into());
    }
    if text.chars().count() > MAX_MESSAGE_CHARS || text.contains('\0') {
        return Err(format!(
            "Messages are limited to {MAX_MESSAGE_CHARS} characters."
        ));
    }
    Ok(())
}

async fn post_message(target: SocketAddrV4, message: &WireMessage) -> Result<(), String> {
    let body = serde_json::to_vec(message).map_err(|error| error.to_string())?;
    let request = http::request(target, Method::POST, "/v1/messages")
        .header(header::CONTENT_TYPE, "application/json")
        .body(http::bytes_body(body))
        .expect("valid message request");
    let reply = http::short_call(target, request).await?;
    if reply.code.is_success() {
        return Ok(());
    }
    Err(if reply.body.is_empty() {
        format!("The receiver returned HTTP {}.", reply.code.as_u16())
    } else {
        String::from_utf8_lossy(&reply.body).into_owned()
    })
}

struct Discovered {
    name: String,
    addresses: Vec<SocketAddrV4>,
    chat: bool,
}

fn discovered(devices: &[Device], id: &str) -> Option<Discovered> {
    devices
        .iter()
        .find(|device| device_contact_id(device).as_deref() == Some(id))
        .map(|device| Discovered {
            name: device.name.clone(),
            addresses: device.addresses.clone(),
            chat: device.chat,
        })
}

impl TransferService {
    fn receive_dir(&self, contact: &Contact) -> Option<PathBuf> {
        self.folders
            .as_ref()
            .map(|folders| folders.root.join(RECEIVED_DIR).join(folder_name(contact)))
    }

    /// Loads contacts and starts the records writer. Called before the listener starts.
    pub(super) async fn load_records(self: &Arc<Self>) {
        let Some(folders) = self.folders.clone() else {
            self.state.lock().unwrap().chat.error = Some(
                "Conversation records are unavailable. Conversations are kept until UAV GCS closes."
                    .into(),
            );
            self.changed();
            return;
        };
        let service = Arc::downgrade(self);
        let opened = tokio::task::spawn_blocking(move || {
            let contacts = open_records(&folders)?;
            let journal = Journal::start(folders.records, move |error| {
                if let Some(service) = service.upgrade() {
                    service.state.lock().unwrap().chat.error =
                        Some(format!("Could not save conversation records: {error}"));
                    service.changed();
                }
            })?;
            Ok::<_, String>((contacts, journal))
        })
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result);
        {
            let mut state = self.state.lock().unwrap();
            match opened {
                Ok((contacts, journal)) => {
                    state.chat.contacts = contacts;
                    state.chat.store = Store::Journal(journal);
                }
                Err(error) => {
                    log::warn!("Conversation records are unavailable: {error}");
                    state.chat.error = Some(format!(
                        "Conversation records are unavailable, so new history is kept only until UAV GCS closes. {error}"
                    ));
                }
            }
        }
        self.changed();
    }

    pub(super) fn contact_views(
        &self,
        state: &ServiceState,
        devices: &[Device],
    ) -> Vec<ContactView> {
        let view = |contact: &Contact, online: bool, saved: bool, addresses: Vec<SocketAddrV4>| {
            ContactView {
                id: contact.id.clone(),
                name: contact.display_name().to_owned(),
                device_name: contact.name.clone(),
                alias: contact.alias.clone(),
                auto_receive: contact.auto_receive,
                chat: contact.chat,
                online,
                saved,
                addresses,
                unread: contact.unread,
                last: contact.last.clone(),
                revision: state.chat.revisions.get(&contact.id).copied().unwrap_or(0),
                receive_dir: self.receive_dir(contact),
                history_file: self
                    .folders
                    .as_ref()
                    .map(|folders| history_path(&folders.records, &contact.id)),
            }
        };
        let mut views = Vec::new();
        let mut listed = HashSet::new();
        for contact in state.chat.contacts.values() {
            let found = discovered(devices, &contact.id);
            let mut addresses = found
                .as_ref()
                .map(|device| device.addresses.clone())
                .unwrap_or_default();
            for address in &contact.addresses {
                if !addresses.contains(address) {
                    addresses.push(*address);
                }
            }
            listed.insert(contact.id.clone());
            views.push(view(contact, found.is_some(), true, addresses));
        }
        for device in devices {
            let Some(id) = device_contact_id(device) else {
                continue;
            };
            if !listed.insert(id.clone()) {
                continue;
            }
            let contact = Contact {
                id,
                name: device.name.clone(),
                alias: None,
                auto_receive: false,
                chat: device.chat,
                addresses: Vec::new(),
                unread: 0,
                last: None,
            };
            views.push(view(&contact, true, false, device.addresses.clone()));
        }
        views
    }

    /// Stores a discovered device as a contact the first time the operator interacts with it.
    fn ensure_contact<'a>(
        &self,
        state: &'a mut ServiceState,
        id: &str,
    ) -> Result<&'a mut Contact, String> {
        if !valid_contact_id(id) {
            return Err("Unknown conversation.".into());
        }
        if !state.chat.contacts.contains_key(id) {
            let devices = self.local_devices(state);
            let device =
                discovered(&devices, id).ok_or("This computer is no longer on the network.")?;
            state.chat.upsert(id, &device.name, None, device.chat);
            state.chat.save_contacts();
        }
        Ok(state.chat.contacts.get_mut(id).expect("stored contact"))
    }

    /// Addresses to try for a contact: currently discovered ones first, then remembered ones.
    fn targets(&self, state: &ServiceState, id: &str) -> Vec<SocketAddrV4> {
        let devices = self.local_devices(state);
        let mut targets = discovered(&devices, id)
            .map(|device| device.addresses)
            .unwrap_or_default();
        if let Some(contact) = state.chat.contacts.get(id) {
            for address in &contact.addresses {
                if !targets.contains(address) {
                    targets.push(*address);
                }
            }
        }
        targets.retain(|target| super::is_local_target(*target.ip(), &state.interfaces));
        targets
    }

    pub(super) fn listener_port(&self) -> Option<u16> {
        self.state
            .lock()
            .unwrap()
            .listener
            .as_ref()
            .map(|listener| listener.port)
    }

    pub(super) fn identity(&self) -> Identity {
        Identity {
            id: self.id.clone(),
            name: self.name.clone(),
            chat: true,
        }
    }

    pub(super) async fn send_message(
        self: &Arc<Self>,
        contact: &str,
        text: String,
    ) -> Result<(), String> {
        validate_text(&text)?;
        let id = random_id()?;
        let targets = {
            let mut state = self.state.lock().unwrap();
            if !self.ensure_contact(&mut state, contact)?.chat {
                return Err(FILES_ONLY.into());
            }
            let targets = self.targets(&state, contact);
            state.chat.sending.insert(id.clone());
            state.chat.append(
                contact,
                Record::Message {
                    id: id.clone(),
                    direction: Direction::Outgoing,
                    text: text.clone(),
                    at_ms: now_ms(),
                },
            );
            targets
        };
        self.changed();
        let message = WireMessage {
            id,
            sender_id: self.id.clone(),
            sender: self.name.clone(),
            text,
            reply_port: self.listener_port(),
        };
        tokio::spawn(self.clone().deliver(contact.to_owned(), message, targets));
        Ok(())
    }

    pub(super) async fn retry_message(
        self: &Arc<Self>,
        contact: &str,
        id: &str,
    ) -> Result<(), String> {
        let records = self.read_history(contact).await?;
        let sending = self.state.lock().unwrap().chat.sending.clone();
        let text = fold(records, &sending)
            .into_iter()
            .find_map(|entry| match entry {
                ChatEntry::Message {
                    id: entry_id,
                    direction: Direction::Outgoing,
                    text,
                    delivery: Delivery::Failed,
                    ..
                } if entry_id == id => Some(text),
                _ => None,
            })
            .ok_or("This message cannot be sent again.")?;
        let targets = {
            let mut state = self.state.lock().unwrap();
            if !self.ensure_contact(&mut state, contact)?.chat {
                return Err(FILES_ONLY.into());
            }
            if !state.chat.sending.insert(id.to_owned()) {
                return Ok(());
            }
            *state.chat.revisions.entry(contact.to_owned()).or_default() += 1;
            self.targets(&state, contact)
        };
        self.changed();
        // The receiver ignores an ID it has already stored, so a retry cannot duplicate text.
        let message = WireMessage {
            id: id.to_owned(),
            sender_id: self.id.clone(),
            sender: self.name.clone(),
            text,
            reply_port: self.listener_port(),
        };
        tokio::spawn(self.clone().deliver(contact.to_owned(), message, targets));
        Ok(())
    }

    async fn deliver(
        self: Arc<Self>,
        contact: String,
        message: WireMessage,
        targets: Vec<SocketAddrV4>,
    ) {
        let mut error = Some("No reachable address is known for this computer.".to_owned());
        for target in targets {
            if !self.can_connect(target) {
                continue;
            }
            match post_message(target, &message).await {
                Ok(()) => {
                    error = None;
                    break;
                }
                Err(failure) => error = Some(failure),
            }
        }
        {
            let mut state = self.state.lock().unwrap();
            state.chat.sending.remove(&message.id);
            state.chat.append(
                &contact,
                Record::Delivery {
                    id: message.id,
                    delivered: error.is_none(),
                    at_ms: now_ms(),
                    error,
                },
            );
        }
        self.changed();
    }

    pub(super) fn receive_message(
        &self,
        peer: Ipv4Addr,
        message: WireMessage,
    ) -> Result<(), (StatusCode, String)> {
        if !valid_id(&message.id)
            || !valid_id(&message.sender_id)
            || !valid_device_name(&message.sender)
            || message.sender_id == self.id
        {
            return Err((
                StatusCode::BAD_REQUEST,
                "Invalid message ID or sender.".into(),
            ));
        }
        validate_text(&message.text).map_err(|error| (StatusCode::BAD_REQUEST, error))?;
        {
            let mut state = self.state.lock().unwrap();
            if !state.receiving || self.closed.is_cancelled() {
                return Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    "This computer has paused receiving.".into(),
                ));
            }
            if !state.chat.allow(peer, Instant::now()) {
                return Err((
                    StatusCode::TOO_MANY_REQUESTS,
                    "Too many messages. Try again later.".into(),
                ));
            }
            if !state.chat.remember(&message.id) {
                return Ok(());
            }
            let address = message
                .reply_port
                .filter(|port| *port != 0)
                .map(|port| SocketAddrV4::new(peer, port));
            state
                .chat
                .upsert(&message.sender_id, &message.sender, address, true);
            state.chat.append(
                &message.sender_id,
                Record::Message {
                    id: message.id,
                    direction: Direction::Incoming,
                    text: message.text,
                    at_ms: now_ms(),
                },
            );
        }
        self.changed();
        Ok(())
    }

    /// Adds a computer by address, asking it for its identity. Versions without conversations
    /// answer 404 and become file-only contacts keyed by their IP address.
    pub(super) async fn add_address(
        self: &Arc<Self>,
        target: SocketAddrV4,
    ) -> Result<String, String> {
        if !self.can_connect(target) {
            return Err("Enter an IPv4 address and port on a directly connected network.".into());
        }
        let request = http::request(target, Method::GET, "/v1/identity")
            .body(http::bytes_body(""))
            .expect("valid identity request");
        let reply = http::short_call(target, request).await?;
        let (id, name, chat) = match reply.code {
            StatusCode::OK => {
                let identity: Identity = serde_json::from_slice(&reply.body)
                    .map_err(|_| "The computer returned an invalid identity.")?;
                if !valid_id(&identity.id) || !valid_device_name(&identity.name) {
                    return Err("The computer returned an invalid identity.".into());
                }
                if identity.id == self.id {
                    return Err("This address belongs to this computer.".into());
                }
                (identity.id, identity.name, identity.chat)
            }
            StatusCode::NOT_FOUND => (ip_contact_id(*target.ip()), target.to_string(), false),
            code => {
                return Err(if reply.body.is_empty() {
                    format!("The computer returned HTTP {}.", code.as_u16())
                } else {
                    String::from_utf8_lossy(&reply.body).into_owned()
                })
            }
        };
        {
            let mut state = self.state.lock().unwrap();
            let name = state
                .chat
                .contacts
                .get(&id)
                .filter(|_| !chat)
                .map_or(name, |contact| contact.name.clone());
            state.chat.upsert(&id, &name, Some(target), chat);
            state.chat.save_contacts();
        }
        self.changed();
        Ok(id)
    }

    pub(super) async fn send_files(
        self: &Arc<Self>,
        contact: &str,
        paths: Vec<PathBuf>,
    ) -> Result<(), String> {
        let (target, name, identify) = {
            let mut state = self.state.lock().unwrap();
            let entry = self.ensure_contact(&mut state, contact)?;
            let (name, identify) = (entry.display_name().to_owned(), entry.chat);
            let target = self
                .targets(&state, contact)
                .into_iter()
                .next()
                .ok_or_else(|| format!("No reachable address is known for {name}."))?;
            (target, name, identify)
        };
        let link = OutgoingLink {
            contact: contact.to_owned(),
            identify,
        };
        self.send(target, Some(name), paths, Some(link)).await
    }

    /// Records the start of an outgoing transfer. Called with the job already registered.
    pub(super) fn link_outgoing(
        state: &mut ServiceState,
        contact: &str,
        view: &TransferView,
        sources: &[PathBuf],
    ) {
        state.chat.links.insert(
            view.id.clone(),
            Link {
                contact: contact.to_owned(),
                recorded: None,
            },
        );
        state
            .chat
            .append(contact, transfer_record(view, sources.to_vec()));
    }

    /// Files an incoming offer under its sender's conversation and returns the folder to
    /// approve it into when the operator enabled automatic reception for that contact.
    pub(super) fn link_incoming(
        &self,
        state: &mut ServiceState,
        job: &Incoming,
        sender_id: Option<&str>,
        reply_port: Option<u16>,
    ) -> Option<PathBuf> {
        let view = job.view();
        let contact = sender_id.map_or_else(|| ip_contact_id(job.peer), str::to_owned);
        let address = reply_port
            .filter(|port| *port != 0)
            .map(|port| SocketAddrV4::new(job.peer, port));
        let auto_receive = state
            .chat
            .upsert(&contact, &view.peer, address, sender_id.is_some())
            .auto_receive;
        state.chat.links.insert(
            job.id.clone(),
            Link {
                contact: contact.clone(),
                recorded: None,
            },
        );
        state
            .chat
            .append(&contact, transfer_record(&view, Vec::new()));
        let stored = state.chat.contacts.get(&contact)?;
        auto_receive.then(|| self.receive_dir(stored)).flatten()
    }

    pub(super) async fn accept_transfer(
        self: &Arc<Self>,
        contact: &str,
        id: &str,
        destination: Option<PathBuf>,
    ) -> Result<(), String> {
        let (job, folder) = {
            let state = self.state.lock().unwrap();
            let linked = state
                .chat
                .links
                .get(id)
                .is_some_and(|link| link.contact == contact);
            let job = state
                .incoming
                .iter()
                .find(|job| job.id == id)
                .filter(|_| linked)
                .cloned()
                .ok_or("This transfer request has ended.")?;
            let folder = match destination.clone() {
                Some(folder) => folder,
                None => state
                    .chat
                    .contacts
                    .get(contact)
                    .and_then(|contact| self.receive_dir(contact))
                    .ok_or("The receive folder is unavailable. Choose a folder instead.")?,
            };
            (job, folder)
        };
        if destination.is_none() {
            let create = folder.clone();
            tokio::task::spawn_blocking(move || fs::create_dir_all(create))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| format!("Could not create {}: {error}", folder.display()))?;
        }
        job.approve(folder).await?;
        self.changed();
        Ok(())
    }

    pub(super) fn auto_receive(self: &Arc<Self>, job: Arc<Incoming>, folder: PathBuf) {
        let service = self.clone();
        tokio::spawn(async move {
            let create = folder.clone();
            let created = tokio::task::spawn_blocking(move || fs::create_dir_all(create))
                .await
                .map_err(|error| error.to_string())
                .and_then(|result| result.map_err(|error| error.to_string()));
            let result = match created {
                Ok(()) => job.approve(folder).await,
                Err(error) => Err(error),
            };
            if let Err(error) = result {
                // The request stays pending, so the operator can still accept it manually.
                log::warn!(
                    "Could not receive transfer {} automatically: {error}",
                    job.id
                );
            }
            service.changed();
        });
    }

    pub(super) fn set_alias(&self, contact: &str, alias: &str) -> Result<(), String> {
        let alias = alias.trim();
        if alias.chars().count() > MAX_ALIAS_CHARS || alias.chars().any(char::is_control) {
            return Err(format!(
                "Display names are limited to {MAX_ALIAS_CHARS} characters."
            ));
        }
        {
            let mut state = self.state.lock().unwrap();
            self.ensure_contact(&mut state, contact)?.alias =
                (!alias.is_empty()).then(|| alias.to_owned());
            state.chat.save_contacts();
        }
        self.changed();
        Ok(())
    }

    pub(super) fn set_auto_receive(&self, contact: &str, enabled: bool) -> Result<(), String> {
        {
            let mut state = self.state.lock().unwrap();
            self.ensure_contact(&mut state, contact)?.auto_receive = enabled;
            state.chat.save_contacts();
        }
        self.changed();
        Ok(())
    }

    pub(super) fn mark_read(&self, contact: &str) {
        let mut state = self.state.lock().unwrap();
        let Some(entry) = state.chat.contacts.get_mut(contact) else {
            return;
        };
        if entry.unread == 0 {
            return;
        }
        entry.unread = 0;
        state.chat.save_contacts();
        drop(state);
        self.changed();
    }

    async fn read_history(&self, contact: &str) -> Result<Vec<Record>, String> {
        if !valid_contact_id(contact) {
            return Err("Unknown conversation.".into());
        }
        let pending = {
            let state = self.state.lock().unwrap();
            match &state.chat.store {
                Store::Memory(history) => {
                    return Ok(history.get(contact).cloned().unwrap_or_default())
                }
                Store::Journal(journal) => journal.read(contact),
            }
        };
        pending
            .await
            .map_err(|_| "Conversation records are closed.".to_owned())?
    }

    pub(super) async fn history(&self, contact: &str) -> Result<History, String> {
        let records = self.read_history(contact).await?;
        let sending = self.state.lock().unwrap().chat.sending.clone();
        Ok(History(fold(records, &sending)))
    }

    /// Opens the received folder of an incoming transfer or reveals an outgoing source.
    pub(super) async fn open_transfer(&self, contact: &str, id: &str) -> Result<(), String> {
        let live = {
            let state = self.state.lock().unwrap();
            if state
                .chat
                .links
                .get(id)
                .is_some_and(|link| link.contact != contact)
            {
                return Err("This transfer belongs to another conversation.".into());
            }
            let incoming = state.incoming.iter().find(|job| job.id == id).map(|job| {
                let view = job.view();
                (
                    Direction::Incoming,
                    (view.phase == Phase::Complete)
                        .then_some(view.destination)
                        .flatten(),
                )
            });
            let outgoing = state
                .outgoing
                .iter()
                .find(|job| job.id == id)
                .map(|job| (Direction::Outgoing, job.source_paths().first().cloned()));
            incoming.or(outgoing)
        };
        let (direction, path) = match live {
            Some(found) => found,
            None => self.recorded_location(contact, id).await?,
        };
        let path = path.ok_or(match direction {
            Direction::Incoming => "The transfer has not finished saving.",
            Direction::Outgoing => "The source location was not recorded.",
        })?;
        tokio::task::spawn_blocking(move || {
            let metadata = regular_entry(&path)?;
            let result = match direction {
                Direction::Incoming if metadata.is_dir() => {
                    tauri_plugin_opener::open_path(&path, None::<&str>)
                }
                Direction::Incoming => return Err("The receive folder is missing.".into()),
                Direction::Outgoing => tauri_plugin_opener::reveal_item_in_dir(&path),
            };
            result.map_err(|error| format!("Could not open {}: {error}", path.display()))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    async fn recorded_location(
        &self,
        contact: &str,
        id: &str,
    ) -> Result<(Direction, Option<PathBuf>), String> {
        let mut found = None;
        for record in self.read_history(contact).await? {
            match record {
                Record::Transfer {
                    id: record_id,
                    direction,
                    sources,
                    ..
                } if record_id == id => {
                    found = Some((direction, sources.into_iter().next()));
                }
                Record::TransferEnd {
                    id: record_id,
                    phase,
                    destination,
                    ..
                } if record_id == id => {
                    if let Some((Direction::Incoming, path)) = &mut found {
                        *path = destination.filter(|_| phase == Phase::Complete);
                    }
                }
                _ => {}
            }
        }
        found.ok_or_else(|| "This transfer is not in the conversation.".into())
    }

    /// Opens a contact's receive folder, or the shared `lan` folder without a contact.
    pub(super) async fn open_folder(&self, contact: Option<&str>) -> Result<(), String> {
        let path = match contact {
            Some(contact) => {
                let state = self.state.lock().unwrap();
                state
                    .chat
                    .contacts
                    .get(contact)
                    .and_then(|contact| self.receive_dir(contact))
            }
            None => self.folders.as_ref().map(|folders| folders.root.clone()),
        }
        .ok_or("The folder is unavailable.")?;
        tokio::task::spawn_blocking(move || {
            fs::create_dir_all(&path)
                .map_err(|error| format!("Could not create {}: {error}", path.display()))?;
            tauri_plugin_opener::open_path(&path, None::<&str>)
                .map_err(|error| format!("Could not open {}: {error}", path.display()))
        })
        .await
        .map_err(|error| error.to_string())?
    }

    /// Appends the end of each linked transfer once per terminal phase. A retried transfer
    /// can end again, and its newer end supersedes the earlier one.
    pub(super) fn record_finished(state: &mut ServiceState) -> bool {
        let mut ends = Vec::new();
        let mut live = HashSet::new();
        let views = state
            .incoming
            .iter()
            .map(|job| job.view())
            .chain(state.outgoing.iter().map(|job| job.view()));
        for view in views {
            live.insert(view.id.clone());
            let Some(link) = state.chat.links.get(&view.id) else {
                continue;
            };
            if !view.phase.active() && link.recorded != Some(view.phase) {
                ends.push((link.contact.clone(), view));
            }
        }
        let recorded = !ends.is_empty();
        for (contact, view) in ends {
            if let Some(link) = state.chat.links.get_mut(&view.id) {
                link.recorded = Some(view.phase);
            }
            state.chat.append(
                &contact,
                Record::TransferEnd {
                    id: view.id,
                    phase: view.phase,
                    at_ms: now_ms(),
                    bytes: view.bytes,
                    files_done: view.files_done,
                    destination: view.destination,
                    saved: view.saved,
                    error: view.error,
                },
            );
        }
        state.chat.links.retain(|id, _| live.contains(id));
        recorded
    }

    pub(super) fn record_transfers(&self) {
        let recorded = Self::record_finished(&mut self.state.lock().unwrap());
        if recorded {
            self.changed();
        }
    }

    pub(super) async fn record_history(self: Arc<Self>) {
        loop {
            tokio::select! {
                _ = self.closed.cancelled() => return,
                _ = self.history.notified() => {},
            }
            self.record_transfers();
        }
    }

    pub(super) fn close_records(state: &mut ServiceState) {
        Self::record_finished(state);
        state.chat.close();
    }
}

fn transfer_record(view: &TransferView, sources: Vec<PathBuf>) -> Record {
    Record::Transfer {
        id: view.id.clone(),
        direction: view.direction,
        at_ms: view.started_at_ms,
        roots: view.roots.clone(),
        root_count: view.root_count,
        file_count: view.file_count,
        total_bytes: view.total_bytes,
        sources,
    }
}

#[cfg(test)]
#[path = "../../../test/rust/lan_transfer/chat.rs"]
mod tests;
