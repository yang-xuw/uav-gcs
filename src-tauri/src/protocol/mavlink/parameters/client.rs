//! Shared parameter lifecycle. Wire-specific clients emit the same records and activity events.
use super::*;
use crate::session::types::MavlinkParameterActivityEvent;

struct StandardFetch {
    target: (u8, u8),
    seen: HashSet<u16>,
    count: u16,
    sent_at: u64,
    retries: u8,
}

#[derive(Default)]
pub(in crate::protocol::mavlink) struct ParameterState {
    pub hammer: hammer::HammerClient,
    standard: Option<StandardFetch>,
    pub events: Vec<ProtocolEvent>,
    pub batch: Option<hammer::ParameterBatch>,
    pub heartbeats: HashMap<(u8, u8), (bool, u64)>,
    probe_target: Option<(u8, u8)>,
    refresh_request_id: Option<String>,
}

impl ParameterState {
    pub(in crate::protocol::mavlink) fn busy(&self) -> bool {
        self.hammer.busy() || self.standard.is_some() || self.batch.is_some()
    }
    fn standard_status(&self, state: &str, message: Option<String>) -> Option<ProtocolEvent> {
        let fetch = self.standard.as_ref()?;
        Some(ProtocolEvent::MavlinkParameterActivity(
            MavlinkParameterActivityEvent {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                system_id: fetch.target.0,
                component_id: fetch.target.1,
                protocol: "standard".into(),
                state: state.into(),
                received: fetch.seen.len(),
                total: fetch.count as usize,
                message,
                request_id: self.refresh_request_id.clone(),
                parameter_id: None,
                timestamp_ms: now_millis(),
                transfer: None,
            },
        ))
    }
}

impl MavlinkAdapter {
    pub(in crate::protocol::mavlink) fn start_parameter_refresh(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.parameters.busy() {
            return Err("A parameter request is still pending".into());
        }
        let system = payload
            .map(|value| payload_u8(value, "systemId"))
            .transpose()?
            .flatten()
            .or(self.target_system)
            .ok_or("Wait for a vehicle HEARTBEAT before requesting parameters")?;
        let component = payload
            .map(|value| payload_u8(value, "componentId"))
            .transpose()?
            .flatten()
            .or(self.target_component)
            .unwrap_or(1);
        if system == 0 || component == 0 {
            return Err("Select a nonzero vehicle system/component address".into());
        }
        let target = (system, component);
        let mode = payload
            .and_then(|value| value.get("protocol"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("auto");
        if !matches!(mode, "auto" | "standard" | "hammer") {
            return Err("Unknown parameter protocol".into());
        }
        self.parameters.refresh_request_id = payload
            .and_then(|value| value.get("requestId"))
            .map(|value| {
                value
                    .as_str()
                    .filter(|id| !id.is_empty() && id.len() <= 128)
                    .map(str::to_owned)
                    .ok_or("Invalid parameter refresh request ID")
            })
            .transpose()?;
        self.parameters.standard = None;
        let px4 = self.is_px4_target(target);
        if mode == "standard" || mode == "auto" && px4 {
            return Ok(self.begin_standard_parameters(target));
        }
        let mut output = ProtocolOutput::new();
        self.parameters.probe_target = Some(target);
        self.parameters.hammer.start(
            target,
            mode == "auto",
            self.parameters.refresh_request_id.clone(),
            &mut output,
        )?;
        self.parameters.events.extend(output.protocol_events);
        Ok(output.pending_tx)
    }

    fn begin_standard_parameters(&mut self, target: (u8, u8)) -> Vec<Vec<u8>> {
        self.parameters
            .events
            .push(ProtocolEvent::MavlinkParameterDefinitions(
                hammer::capabilities::missing(target),
            ));
        self.parameters.standard = Some(StandardFetch {
            target,
            seen: HashSet::new(),
            count: 0,
            sent_at: now_millis(),
            retries: 0,
        });
        if let Some(event) = self.parameters.standard_status("loading", None) {
            self.parameters.events.push(event);
        }
        let mut frames = vec![];
        if self.is_px4_target(target) {
            frames.push(build_autopilot_version_request(target.0, target.1));
        }
        frames.push(serialize_message(&MavMessage::PARAM_REQUEST_LIST(
            mavlink::dialects::ardupilotmega::PARAM_REQUEST_LIST_DATA {
                target_system: target.0,
                target_component: target.1,
            },
        )));
        frames
    }

    pub(in crate::protocol::mavlink) fn cancel_parameter_refresh(
        &mut self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.parameters.batch.is_some() {
            return Err("Use Cancel save to stop the active parameter batch".into());
        }
        if let Some(payload) = payload {
            let request_id = payload
                .get("requestId")
                .and_then(serde_json::Value::as_str)
                .ok_or("Select an active parameter refresh request ID")?;
            let target = payload_u8(payload, "systemId")?.zip(payload_u8(payload, "componentId")?);
            let active_target = self
                .parameters
                .standard
                .as_ref()
                .map(|fetch| fetch.target)
                .or_else(|| self.parameters.hammer.download_target());
            if target.is_none()
                || target != active_target
                || self.parameters.refresh_request_id.as_deref() != Some(request_id)
            {
                return Err("The selected parameter refresh is no longer active".into());
            }
        }
        self.parameters.hammer.cancel();
        if let Some(event) = self
            .parameters
            .standard_status("ready", Some("Stopped retrying the parameter list".into()))
        {
            self.parameters.events.push(event);
        }
        self.parameters.standard = None;
        self.parameters.probe_target = None;
        Ok(vec![])
    }

    pub(in crate::protocol::mavlink) fn note_standard_parameter(
        &mut self,
        message: &mavlink::dialects::ardupilotmega::PARAM_VALUE_DATA,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) {
        let Some(fetch) = &mut self.parameters.standard else {
            return;
        };
        if fetch.target != (header.system_id, header.component_id)
            || message.param_count == 0
            || message.param_index >= message.param_count
        {
            return;
        }
        if fetch.count != message.param_count {
            fetch.count = message.param_count;
            fetch.seen.clear();
        }
        if fetch.seen.insert(message.param_index) {
            fetch.sent_at = now_millis();
            fetch.retries = 0;
        }
        let complete = fetch.seen.len() == fetch.count as usize;
        if let Some(event) = self
            .parameters
            .standard_status(if complete { "ready" } else { "loading" }, None)
        {
            output.protocol_events.push(event);
        }
        if complete {
            self.parameters.standard = None;
        }
    }

    pub(in crate::protocol::mavlink) fn parameter_idle(
        &mut self,
        now: u64,
        output: &mut ProtocolOutput,
    ) {
        output.protocol_events.append(&mut self.parameters.events);
        self.guard_parameter_batch(now, output);
        if self.parameters.hammer.idle(now, output) {
            if let Some(target) = self.parameters.probe_target.take() {
                output
                    .pending_tx
                    .extend(self.begin_standard_parameters(target));
                return;
            }
        }
        self.advance_parameter_batch(output);
        let Some(fetch) = &mut self.parameters.standard else {
            return;
        };
        if now.saturating_sub(fetch.sent_at) < 2000 {
            return;
        }
        if fetch.retries >= 3 {
            if let Some(event) = self.parameters.standard_status(
                "error",
                Some("Parameter download timed out; partial values are retained".into()),
            ) {
                output.protocol_events.push(event);
            }
            self.parameters.standard = None;
            return;
        }
        fetch.retries += 1;
        fetch.sent_at = now;
        let missing = (0..fetch.count).find(|index| !fetch.seen.contains(index));
        let frame = match missing.filter(|index| *index <= i16::MAX as u16) {
            Some(index) => serialize_message(&MavMessage::PARAM_REQUEST_READ(
                mavlink::dialects::ardupilotmega::PARAM_REQUEST_READ_DATA {
                    target_system: fetch.target.0,
                    target_component: fetch.target.1,
                    param_id: "".into(),
                    param_index: index as i16,
                },
            )),
            None => serialize_message(&MavMessage::PARAM_REQUEST_LIST(
                mavlink::dialects::ardupilotmega::PARAM_REQUEST_LIST_DATA {
                    target_system: fetch.target.0,
                    target_component: fetch.target.1,
                },
            )),
        };
        output.pending_tx.push(frame);
    }
}
