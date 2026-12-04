use super::connection::{self, Connection, Identity, Selection};
use super::package::Package;
use super::transfer::{self, Event, Outcome};
use super::types::{DeviceInfo, PackageInfo};
use super::{Error, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Inspect,
    Update,
    Abort,
    Reboot,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    timestamp_ms: u64,
    level: String,
    message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    revision: u64,
    task_id: Option<String>,
    running: bool,
    cancel_requested: bool,
    action: Option<Action>,
    stage: String,
    percent: f64,
    message: String,
    port_name: Option<String>,
    source_port_name: Option<String>,
    device: Option<DeviceInfo>,
    package: Option<PackageInfo>,
    committed: bool,
    reboot_confirmed: bool,
    logs: Vec<LogEntry>,
}
impl Default for Snapshot {
    fn default() -> Self {
        Self {
            revision: 0,
            task_id: None,
            running: false,
            cancel_requested: false,
            action: None,
            stage: "idle".into(),
            percent: 0.0,
            message: "Select a package and start the update before resetting the device.".into(),
            port_name: None,
            source_port_name: None,
            device: None,
            package: None,
            committed: false,
            reboot_confirmed: false,
            logs: vec![],
        }
    }
}

const MAX_TASK_LOG_ENTRIES: usize = 200;

fn push_log(logs: &mut Vec<LogEntry>, level: &str, message: String) {
    if logs.len() >= MAX_TASK_LOG_ENTRIES {
        logs.remove(0);
    }
    logs.push(LogEntry {
        timestamp_ms: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        level: level.into(),
        message,
    });
}

struct Inner {
    snapshot: Snapshot,
    cancel: Arc<AtomicBool>,
    emitted_at: Instant,
    identity: Option<Identity>,
    /// Handshaken bootloader found by background detection. Keeping the port
    /// open hands the device to the next task without another handshake.
    retained: Option<Connection>,
}
impl Default for Inner {
    fn default() -> Self {
        Self {
            snapshot: Snapshot::default(),
            cancel: Arc::new(AtomicBool::new(false)),
            emitted_at: Instant::now(),
            identity: None,
            retained: None,
        }
    }
}
#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
}

struct DetectionTask {
    cancel: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct CdcFirmwareState {
    shared: Arc<Shared>,
    detection: Mutex<Option<DetectionTask>>,
}

impl CdcFirmwareState {
    pub fn is_running(&self) -> bool {
        self.shared
            .inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .snapshot
            .running
    }

    /// Stops background detection. `release` also closes a retained bootloader port.
    pub fn stop_detection(&self, release: bool) {
        let task = self
            .detection
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        if let Some(task) = task {
            task.cancel.store(true, Ordering::SeqCst);
            let _ = task.handle.join();
        }
        if release {
            self.shared
                .inner
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .retained = None;
        }
    }
}
impl Shared {
    fn snapshot(&self) -> Snapshot {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .snapshot
            .clone()
    }
    fn connected(&self, app: &AppHandle, identity: &Identity, info: &DeviceInfo) {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .identity = Some(identity.clone());
        self.update(app, |snapshot| {
            snapshot.port_name = Some(identity.port.clone());
            snapshot.device = Some(info.clone());
            let installed = if info.flags & 1 != 0 {
                format!("installed version {}", info.installed_firmware_version)
            } else {
                "no valid firmware".to_owned()
            };
            push_log(
                &mut snapshot.logs,
                "info",
                format!(
                    "CDC bootloader on {}: target {}, hardware {}, bootloader {}, {installed}",
                    identity.port, info.target_id, info.hardware_revision, info.bootloader_version
                ),
            );
        });
    }
    fn log(&self, app: &AppHandle, level: &str, message: String) {
        self.update(app, |snapshot| push_log(&mut snapshot.logs, level, message));
    }
    /// Clears device details before a new scan; they belong to a device that
    /// may since have rebooted or been unplugged.
    fn forget_device(&self, app: &AppHandle) {
        {
            let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            inner.identity = None;
            inner.retained = None;
        }
        self.update(app, |snapshot| {
            snapshot.device = None;
            snapshot.port_name = None;
        });
    }
    fn detected(&self, app: &AppHandle, (client, info, identity): Connection) {
        {
            let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if inner.snapshot.running {
                return;
            }
            inner.identity = Some(identity.clone());
            inner.retained = Some((client, info.clone(), identity.clone()));
        }
        self.update(app, |snapshot| {
            snapshot.port_name = Some(identity.port);
            snapshot.device = Some(info);
        });
    }
    fn take_retained(&self) -> Option<Connection> {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .retained
            .take()
    }
    fn update(&self, app: &AppHandle, edit: impl FnOnce(&mut Snapshot)) {
        let event = {
            let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            let old_stage = inner.snapshot.stage.clone();
            edit(&mut inner.snapshot);
            inner.snapshot.revision += 1;
            let changed_stage = old_stage != inner.snapshot.stage;
            if changed_stage {
                let message = inner.snapshot.message.clone();
                let level = match inner.snapshot.stage.as_str() {
                    "error" => "error",
                    "warning" | "committed" | "cancelled" => "warn",
                    _ => "info",
                };
                push_log(&mut inner.snapshot.logs, level, message);
            }
            if changed_stage
                || !inner.snapshot.running
                || inner.snapshot.cancel_requested
                || inner.emitted_at.elapsed() >= Duration::from_millis(80)
            {
                inner.emitted_at = Instant::now();
                Some(inner.snapshot.clone())
            } else {
                None
            }
        };
        if let Some(event) = event {
            let _ = app.emit("cdc-firmware-status", event);
        }
    }
    fn claim(
        &self,
        action: Action,
        selection: &Selection,
        task_id: Option<String>,
    ) -> Result<Arc<AtomicBool>> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if inner.snapshot.running {
            return Err(Error::Invalid(
                "A CDC firmware task is already running".into(),
            ));
        }
        let revision = inner.snapshot.revision + 1;
        inner.snapshot = Snapshot {
            revision,
            task_id: Some(task_id.unwrap_or_else(|| format!("cdc-{revision}"))),
            running: true,
            action: Some(action),
            port_name: selection.port.clone(),
            source_port_name: selection.source_port().map(str::to_owned),
            ..Snapshot::default()
        };
        inner.cancel = Arc::new(AtomicBool::new(false));
        Ok(inner.cancel.clone())
    }
    fn request_cancel(&self, task_id: Option<&str>) -> Option<Snapshot> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if !inner.snapshot.running
            || inner.snapshot.committed
            || (task_id.is_some() && inner.snapshot.task_id.as_deref() != task_id)
        {
            return None;
        }
        inner.cancel.store(true, Ordering::SeqCst);
        inner.snapshot.cancel_requested = true;
        inner.snapshot.message =
            "Cancellation requested; waiting for the current command to finish.".into();
        inner.snapshot.revision += 1;
        Some(inner.snapshot.clone())
    }
    fn progress(&self, app: &AppHandle, stage: &str, percent: f64, message: impl Into<String>) {
        self.update(app, |snapshot| {
            snapshot.stage = stage.into();
            snapshot.percent = percent;
            snapshot.message = message.into();
        });
    }
    fn event(&self, app: &AppHandle, event: Event) {
        match event {
            Event::Device(device) => self.update(app, |snapshot| snapshot.device = Some(device)),
            Event::Log { level, message } => {
                self.update(app, |snapshot| push_log(&mut snapshot.logs, level, message))
            }
            Event::Committed => self.update(app, |snapshot| {
                snapshot.committed = true;
                snapshot.percent = 100.0;
            }),
            Event::Progress {
                stage,
                offset,
                total,
                message,
            } => self.update(app, |snapshot| {
                snapshot.stage = stage.into();
                snapshot.message = message;
                if total > 0 {
                    snapshot.percent = offset as f64 / total as f64 * 100.0;
                }
                if stage == "transferring" {
                    if let Some(info) = &mut snapshot.device {
                        info.next_offset = offset;
                    }
                }
            }),
        }
    }
}

/// Interval before scanning again after a detection pass ends without a device.
const DETECTION_RETRY: Duration = Duration::from_secs(1);
/// Handshake used to confirm that a retained bootloader still answers.
const RETAINED_PROBE_TIMEOUT: Duration = Duration::from_millis(500);

/// Scans every candidate serial port until one answers GET_INFO, then keeps
/// that connection for the next task. A handshake keeps the device in its
/// bootloader, so detection only runs while the tool is visible and idle.
fn detect(shared: &Shared, app: &AppHandle, cancel: &AtomicBool) {
    let mut selection = Selection::automatic();
    loop {
        match connection::connect(&mut selection, None, cancel, Duration::from_secs(60)) {
            Ok(found) => return shared.detected(app, found),
            Err(Error::Cancelled) => return,
            Err(_) => {
                if connection::wait(cancel, DETECTION_RETRY).is_err() {
                    return;
                }
            }
        }
    }
}

/// Uses the bootloader handshaken by detection when it still answers,
/// otherwise waits for the selected device.
fn acquire(
    shared: &Shared,
    app: &AppHandle,
    selection: &mut Selection,
    previous: Option<&Identity>,
    retained: &mut Option<Connection>,
    cancel: &AtomicBool,
    timeout: Duration,
) -> Result<Connection> {
    if let Some((mut client, _, identity)) = retained.take() {
        match client.probe_info(RETAINED_PROBE_TIMEOUT, cancel) {
            Ok(info) => return Ok((client, info, identity)),
            Err(Error::Cancelled) => return Err(Error::Cancelled),
            Err(error) => shared.log(
                app,
                "warn",
                format!(
                    "The bootloader detected on {} no longer responds ({error}); scanning again",
                    identity.port
                ),
            ),
        }
    }
    connection::connect(selection, previous, cancel, timeout)
}

fn waiting_message(selection: &Selection) -> String {
    match selection.source_port() {
        Some(port) => format!("Watching the USB connection for {port}. Reset the device now."),
        None => "Waiting for the CDC bootloader. Reset or reconnect the device now.".to_owned(),
    }
}

fn run_update(
    shared: &Shared,
    app: &AppHandle,
    path: &Path,
    selection: &mut Selection,
    retained: &mut Option<Connection>,
    cancel: &AtomicBool,
) -> Result<Outcome> {
    shared.progress(
        app,
        "validating",
        0.0,
        "Validating package length, CRC32 and SHA-256…",
    );
    let package = Package::load(path, cancel)?;
    shared.update(app, |snapshot| {
        snapshot.package = Some(package.info.clone())
    });
    let mut identity: Option<Identity> = None;
    for reconnect in 0..=3 {
        if reconnect > 0 {
            connection::wait(cancel, super::wire::RETRY_DELAY)?;
        }
        shared.progress(app, if reconnect == 0 { "waiting" } else { "reconnecting" }, shared.snapshot().percent,
            if reconnect == 0 { waiting_message(selection) }
            else { format!("Reconnecting to the same device to check or resume the transfer ({reconnect}/3)…") });
        let (mut client, info, found) = acquire(
            shared,
            app,
            selection,
            identity.as_ref(),
            retained,
            cancel,
            Duration::from_secs(if reconnect == 0 { 60 } else { 30 }),
        )?;
        shared.connected(app, &found, &info);
        identity = Some(found);
        match transfer::upload(&mut client, &info, &package, cancel, &mut |event| {
            shared.event(app, event)
        }) {
            Err(error)
                if !cancel.load(Ordering::SeqCst)
                    && reconnect < 3
                    && (error.transport_failure()
                        || matches!(error, Error::Device { status: 12, .. })) =>
            {
                shared.progress(
                    app,
                    "reconnecting",
                    shared.snapshot().percent,
                    format!("{error}. The same package will be checked again after reconnecting."),
                );
            }
            result => return result,
        }
    }
    unreachable!()
}

/// What the task already knows about its device before connecting.
struct KnownDevice {
    /// Device read earlier, which ABORT and REBOOT must target again.
    expected: Option<(Identity, DeviceInfo)>,
    /// Bootloader connection handed over from background detection.
    retained: Option<Connection>,
}

fn run_action(
    shared: &Shared,
    app: &AppHandle,
    action: Action,
    path: Option<&Path>,
    selection: &mut Selection,
    known: KnownDevice,
    cancel: &AtomicBool,
) -> Result<()> {
    let KnownDevice {
        expected,
        mut retained,
    } = known;
    let outcome = if action == Action::Update {
        Some(run_update(
            shared,
            app,
            path.ok_or_else(|| Error::Invalid("Select a .pkg firmware package".into()))?,
            selection,
            &mut retained,
            cancel,
        )?)
    } else {
        shared.progress(app, "waiting", 0.0, waiting_message(selection));
        let (mut client, info, identity) = acquire(
            shared,
            app,
            selection,
            expected.as_ref().map(|(identity, _)| identity),
            &mut retained,
            cancel,
            Duration::from_secs(60),
        )?;
        shared.connected(app, &identity, &info);
        shared.update(app, |snapshot| snapshot.committed = info.state == 6);
        if let Some((_, before)) = expected {
            if before.transfer_id != info.transfer_id
                || before.boot_session_id != info.boot_session_id
                || before.target_id != info.target_id
            {
                return Err(Error::Invalid("The device restarted or its transfer changed. Review the refreshed device information before trying again.".into()));
            }
        }
        if cancel.load(Ordering::SeqCst) {
            return Err(Error::Cancelled);
        }
        match action {
            Action::Inspect => {
                shared.progress(app, "ready", 0.0, "CDC bootloader information received.");
                None
            }
            Action::Abort => {
                if info.transfer_id == 0 || info.state == 6 || info.flags & 2 == 0 {
                    return Err(Error::Invalid(
                        "No unfinished transfer to abort. A committed update must be rebooted."
                            .into(),
                    ));
                }
                Some(transfer::abort(
                    &mut client,
                    info.transfer_id,
                    &mut |event| shared.event(app, event),
                ))
            }
            Action::Reboot => {
                if info.flags & 1 == 0 || info.flags & 2 != 0 {
                    return Err(Error::Invalid(
                        "Reboot requires valid firmware and no unfinished transfer.".into(),
                    ));
                }
                shared.progress(
                    app,
                    "rebooting",
                    100.0,
                    "Waiting for reboot acknowledgement…",
                );
                let result = transfer::reboot(&mut client, info.transfer_id);
                shared.update(app, |snapshot| { snapshot.reboot_confirmed = result.is_ok(); snapshot.stage = if result.is_ok() { "done" } else { "warning" }.into();
                    snapshot.message = result.map(|_| "Reboot acknowledged. Allow the 3-second boot window to expire.".into())
                        .unwrap_or_else(|error| format!("Reboot was not confirmed: {error}. Firmware contents are unchanged.")); });
                None
            }
            Action::Update => unreachable!(),
        }
    };
    if let Some(outcome) = outcome {
        shared.update(app, |snapshot| match outcome {
            Outcome::Committed {
                reboot_confirmed,
                message,
            } => {
                snapshot.committed = true;
                snapshot.reboot_confirmed = reboot_confirmed;
                snapshot.percent = 100.0;
                snapshot.stage = if reboot_confirmed {
                    "done"
                } else {
                    "committed"
                }
                .into();
                snapshot.message = message;
            }
            Outcome::Cancelled { confirmed, message } => {
                snapshot.stage = if confirmed { "cancelled" } else { "warning" }.into();
                snapshot.message = message;
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn inspect_cdc_firmware_package(
    file_path: String,
) -> std::result::Result<PackageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Package::load(Path::new(&file_path), &AtomicBool::new(false))
            .map(|package| package.info)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn cdc_firmware_status(state: State<'_, CdcFirmwareState>) -> Snapshot {
    state.shared.snapshot()
}

#[tauri::command]
pub fn cancel_cdc_firmware_task(
    app: AppHandle,
    state: State<'_, CdcFirmwareState>,
    task_id: Option<String>,
) {
    if let Some(snapshot) = state.shared.request_cancel(task_id.as_deref()) {
        let _ = app.emit("cdc-firmware-status", snapshot);
    }
}

#[tauri::command]
pub fn start_cdc_firmware_task(
    app: AppHandle,
    state: State<'_, CdcFirmwareState>,
    bootloader: State<'_, crate::BootloaderState>,
    action: Action,
    file_path: Option<String>,
    port_name: Option<String>,
    task_id: Option<String>,
    expected_revision: Option<u64>,
    source_port: Option<String>,
) -> std::result::Result<Snapshot, String> {
    if action == Action::Update
        && file_path
            .as_ref()
            .map_or(true, |path| path.trim().is_empty())
    {
        return Err("Select a .pkg firmware package".into());
    }
    if source_port.is_some() && !matches!(action, Action::Inspect | Action::Update) {
        return Err("Tracking a running USB device is available for inspect and update.".into());
    }
    let _lifecycle = bootloader
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    if bootloader.flash.is_running() {
        return Err("PX4 firmware flashing is already active".into());
    }
    if state.is_running() {
        return Err("A CDC firmware task is already running".into());
    }
    let expected = if matches!(action, Action::Abort | Action::Reboot) {
        let inner = state.shared.inner.lock().unwrap_or_else(|p| p.into_inner());
        if expected_revision.is_some_and(|revision| revision != inner.snapshot.revision) {
            return Err("The CDC bootloader status changed. Read it again before retrying.".into());
        }
        Some((
            inner
                .identity
                .clone()
                .ok_or("Read the device before performing this action")?,
            inner
                .snapshot
                .device
                .clone()
                .ok_or("Read the device before performing this action")?,
        ))
    } else {
        None
    };
    let port_name = port_name.filter(|port| !port.trim().is_empty());
    let mut selection =
        Selection::capture(port_name, source_port.as_deref()).map_err(|error| error.to_string())?;
    bootloader.stop_detection(true)?;
    state.stop_detection(false);
    // Hand a detected bootloader to the task only when it is the device the
    // task targets; dropping any other retained connection closes its port.
    let retained = state
        .shared
        .take_retained()
        .filter(|(_, _, found)| match action {
            Action::Inspect | Action::Update => {
                selection.is_automatic()
                    || selection
                        .port
                        .as_deref()
                        .is_some_and(|port| connection::same_port(port, &found.port))
            }
            Action::Abort | Action::Reboot => expected
                .as_ref()
                .is_some_and(|(identity, _)| connection::same_port(&identity.port, &found.port)),
        });
    let cancel = state
        .shared
        .claim(action, &selection, task_id)
        .map_err(|error| error.to_string())?;
    let initial = state.shared.snapshot();
    let shared = state.shared.clone();
    let handle = app.clone();
    let spawned = std::thread::Builder::new().name("cdc-firmware".into()).spawn(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_action(&shared, &handle, action,
            file_path.as_ref().map(PathBuf::from).as_deref(), &mut selection, KnownDevice { expected, retained }, &cancel)));
        shared.update(&handle, |snapshot| {
            snapshot.running = false;
            match result {
                Ok(Ok(())) => {},
                Ok(Err(Error::Cancelled)) => {
                    let may_have_transfer = action == Action::Update && snapshot.device.is_some();
                    snapshot.stage = if may_have_transfer { "warning" } else { "cancelled" }.into();
                    snapshot.message = if may_have_transfer { "Stopped while reconnecting; ABORT could not be confirmed. Read the device before resuming or aborting its unfinished transfer." }
                        else { "Task cancelled before starting a firmware transfer." }.into();
                },
                Ok(Err(error)) => {
                    snapshot.stage = if cancel.load(Ordering::SeqCst) { "warning" } else { "error" }.into();
                    snapshot.message = if cancel.load(Ordering::SeqCst) { format!("Stopped; device cancellation was not confirmed: {error}. Read the device before retrying.") } else { error.to_string() };
                },
                Err(_) => { snapshot.stage = "error".into(); snapshot.message = "CDC firmware worker stopped unexpectedly. Read the device before retrying.".into(); },
            }
        });
    });
    if let Err(error) = spawned {
        state.shared.update(&app, |snapshot| {
            snapshot.running = false;
            snapshot.stage = "error".into();
            snapshot.message = format!("Could not start CDC firmware worker: {error}");
        });
        return Err(error.to_string());
    }
    Ok(initial)
}

#[tauri::command]
pub fn start_cdc_detection(
    app: AppHandle,
    state: State<'_, CdcFirmwareState>,
    bootloader: State<'_, crate::BootloaderState>,
) -> std::result::Result<(), String> {
    let _lifecycle = bootloader
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    if bootloader.flash.is_running() {
        return Err("Cannot scan for a CDC bootloader while PX4 flashing is active".into());
    }
    if state.is_running() {
        return Err("Cannot scan for a CDC bootloader while a CDC firmware task is active".into());
    }
    bootloader.stop_detection(true)?;
    state.stop_detection(true);
    state.shared.forget_device(&app);
    let cancel = Arc::new(AtomicBool::new(false));
    let shared = state.shared.clone();
    let stop = cancel.clone();
    let handle = std::thread::Builder::new()
        .name("cdc-detection".into())
        .spawn(move || detect(&shared, &app, &stop))
        .map_err(|error| format!("Could not start CDC bootloader detection: {error}"))?;
    *state.detection.lock().unwrap_or_else(|p| p.into_inner()) =
        Some(DetectionTask { cancel, handle });
    Ok(())
}

#[tauri::command]
pub fn stop_cdc_detection(
    state: State<'_, CdcFirmwareState>,
    bootloader: State<'_, crate::BootloaderState>,
) {
    let _lifecycle = bootloader
        .lifecycle_lock
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    state.stop_detection(true);
}

#[cfg(test)]
#[path = "../../../test/rust/cdc_firmware/runtime.rs"]
mod tests;
