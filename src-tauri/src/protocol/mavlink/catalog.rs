//! Remote log discovery and catalog snapshots.
use super::*;

#[derive(Default)]
pub(super) struct LogCatalogState {
    pub(super) target: Option<(u8, u8)>,
    pub(super) entries: HashMap<u32, CollectedLogEntry>,
    pub(super) start_ms: u64,
    pub(super) last_entry_ms: u64,
    pub(super) listing: bool,
    pub(super) has_entries: bool,
    pub(super) emitted: bool,
    pub(super) pending_emit: bool,
}

impl MavlinkAdapter {
    pub(super) fn log_target(&self) -> Option<(u8, u8)> {
        self.ftp.target.or(self.catalog.target).or(self
            .target_system
            .map(|system| (system, self.target_component())))
    }
    pub(super) fn log_source_matches(&self, header: &MavHeader) -> bool {
        self.log_target().is_none_or(|(system, component)| {
            system == header.system_id && (component == 0 || component == header.component_id)
        })
    }
    pub(super) fn handle_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        if self.deletion.batch.is_some() {
            return Err("Cannot refresh catalog while log deletion is active".into());
        }
        self.begin_catalog_refresh()
    }
    pub(super) fn begin_catalog_refresh(&mut self) -> Result<Vec<Vec<u8>>, String> {
        let (target_system, target_component) = self
            .log_target()
            .ok_or_else(|| "No HEARTBEAT target — cannot refresh catalog".to_string())?;
        self.catalog.target = Some((target_system, target_component));

        if self.catalog.listing {
            return Err("Catalog refresh already in progress".into());
        }
        if self.download.active {
            return Err("Cannot refresh catalog while a download is active".into());
        }

        // Reset catalog state.
        self.catalog.entries.clear();
        self.catalog.listing = true;
        self.catalog.has_entries = false;
        self.catalog.emitted = false;
        self.catalog.start_ms = now_millis();
        self.catalog.last_entry_ms = 0;
        self.download.pending_progress =
            Some(self.build_catalog_progress(RemoteLogDownloadState::Listing, None));

        // Send LOG_REQUEST_LIST.
        let msg =
            MavMessage::LOG_REQUEST_LIST(mavlink::dialects::ardupilotmega::LOG_REQUEST_LIST_DATA {
                target_system,
                target_component,
                start: 0,
                end: 0xFFFF,
            });
        Ok(vec![serialize_message(&msg)])
    }
    pub(super) fn handle_log_entry(
        &mut self,
        msg: &mavlink::dialects::ardupilotmega::LOG_ENTRY_DATA,
    ) {
        if !self.catalog.listing {
            return;
        }

        // Explicit empty catalog.
        if msg.num_logs == 0 && msg.size == 0 {
            self.catalog.has_entries = false;
            self.catalog.listing = false;
            self.catalog.pending_emit = true;
            return;
        }

        // Collect by id (latest wins).
        self.catalog.entries.insert(
            msg.id as u32,
            CollectedLogEntry {
                log_id: msg.id as u32,
                size_bytes: msg.size as u64,
                num_logs: msg.num_logs as u32,
                last_log_num: msg.last_log_num as u32,
            },
        );
        self.catalog.has_entries = true;
        self.catalog.last_entry_ms = now_millis();

        // Check num_logs distinct completion.
        if self.catalog.entries.len() >= msg.num_logs as usize {
            self.catalog.listing = false;
            self.catalog.pending_emit = true;
        }
    }
    pub(super) fn build_catalog_progress(
        &self,
        state: RemoteLogDownloadState,
        message: Option<String>,
    ) -> RemoteLogDownloadProgress {
        RemoteLogDownloadProgress {
            system_id: self.log_target().map(|target| target.0),
            component_id: self.log_target().map(|target| target.1),
            session_id: String::new(),
            peer_id: None,
            peer_addr: None,
            log_id: 0,
            state,
            expected_size_bytes: 0,
            received_size_bytes: 0,
            missing_ranges: vec![],
            local_path: None,
            message,
        }
    }
    pub(super) fn remote_log_extension(&self) -> &'static str {
        if self.ftp.target.is_some() {
            return "hlg";
        }
        match self.target_autopilot {
            Some(MavAutopilot::MAV_AUTOPILOT_PX4) => "ulg",
            Some(MavAutopilot::MAV_AUTOPILOT_ARDUPILOTMEGA) => "bin",
            _ => "log",
        }
    }
    pub(super) fn remote_log_file_name(&self, log_id: u32) -> String {
        if let Some(name) = self.ftp.names.get(&log_id) {
            return name.clone();
        }
        format!("LOG{:05}.{}", log_id, self.remote_log_extension())
    }
    pub(super) fn remote_log_directory(&self) -> &'static str {
        remote_log_directory_for_extension(self.remote_log_extension())
    }
}
