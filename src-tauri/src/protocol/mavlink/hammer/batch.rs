//! Sequential, acknowledged saves. A fresh snapshot protects the full configuration baseline.
use super::*;
use crate::session::types::{ParameterBatchEvent, ParameterBatchItem};
use serde::Deserialize;

const HEARTBEAT_MAX_AGE_MS: u64 = 3000;
const MAX_FIELDS: usize = 512;

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum BatchPurpose {
    #[default]
    Configuration,
    Tuning,
}
impl BatchPurpose {
    fn heartbeat_error(self) -> &'static str {
        match self {
            Self::Configuration => "A fresh disarmed heartbeat is required to save configuration",
            Self::Tuning => "A fresh heartbeat is required to save tuning parameters",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    parameter_id: u16,
    value: Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchRequest {
    batch_id: String,
    system_id: u8,
    component_id: u8,
    baseline: Vec<Entry>,
    writes: Vec<Entry>,
    #[serde(default)]
    metadata_hash: Option<String>,
    #[serde(default)]
    purpose: BatchPurpose,
}
struct Expected {
    id: u16,
    name: String,
    kind: u8,
    count: u16,
    size: u16,
    bytes: Vec<u8>,
    metadata: Option<Value>,
}
impl Expected {
    fn runtime_tuning(&self) -> bool {
        let count = match self.name.as_str() {
            "control.pid.rate_kp"
            | "control.pid.rate_ki"
            | "control.pid.rate_kd"
            | "control.pid.attitude_kp"
            | "control.pid.position_kp"
            | "control.pid.velocity_kp"
            | "control.pid.velocity_ki"
            | "control.pid.velocity_kd" => 3,
            "control.pid.derivative_hz"
            | "control.hover_thrust"
            | "control.limit.max_rate"
            | "control.limit.max_torque"
            | "control.limit.integral_limit"
            | "control.limit.max_thrust"
            | "control.limit.max_tilt"
            | "control.limit.max_velocity"
            | "control.limit.max_acceleration" => 1,
            _ => return false,
        };
        self.kind == 6 && self.count == count && self.size == count * 4
    }
    fn prepare(client: &HammerClient, entry: &Entry) -> Result<Self, String> {
        let record = client
            .records
            .get(&entry.parameter_id)
            .ok_or("Read the complete parameter list before saving")?;
        let kind = record
            .param_type
            .trim_start_matches("HAMMER_PARAM_TYPE_")
            .parse()
            .map_err(|_| "Invalid parameter type")?;
        let count = record.element_count.ok_or("Missing parameter count")?;
        let size = record.value_size.ok_or("Missing parameter size")?;
        if record.read_error.is_some() {
            return Err(format!("{} is not readable", record.name));
        }
        let bytes = values::encode(kind, count, size, &entry.value)?;
        Ok(Self {
            id: entry.parameter_id,
            name: record.name.clone(),
            kind,
            count,
            size,
            bytes,
            metadata: record.metadata.clone(),
        })
    }
    fn agrees(&self, client: &HammerClient, expected: &[u8]) -> bool {
        client.records.get(&self.id).is_some_and(|record| {
            if record.name != self.name
                || record.element_count != Some(self.count)
                || record.value_size != Some(self.size)
                || record.param_type != format!("HAMMER_PARAM_TYPE_{}", self.kind)
                || record.metadata != self.metadata
            {
                return false;
            }
            values::encode(self.kind, self.count, self.size, &record.value).is_ok_and(|actual| {
                if self.kind == 6 {
                    actual
                        .chunks_exact(4)
                        .zip(expected.chunks_exact(4))
                        .all(|(a, b)| {
                            f32::from_le_bytes(a.try_into().unwrap())
                                == f32::from_le_bytes(b.try_into().unwrap())
                        })
                } else {
                    actual == expected
                }
            })
        })
    }
}

pub(in crate::protocol::mavlink) struct ParameterBatch {
    id: String,
    target: (u8, u8),
    phase: String,
    baseline: Vec<Expected>,
    writes: Vec<Expected>,
    items: Vec<ParameterBatchItem>,
    index: usize,
    cancelled: bool,
    metadata_hash: Option<String>,
    purpose: BatchPurpose,
}
impl ParameterBatch {
    pub fn retained_bytes(&self) -> usize {
        self.baseline
            .iter()
            .chain(&self.writes)
            .map(|entry| {
                160 + entry.bytes.capacity()
                    + entry.name.capacity()
                    + entry.metadata.as_ref().map(value_memory).unwrap_or(0)
            })
            .sum::<usize>()
            + self
                .items
                .iter()
                .map(|item| 160 + item.name.capacity() + value_memory(&item.value))
                .sum::<usize>()
    }
    fn emit(&self, message: Option<String>, output: &mut ProtocolOutput) {
        output
            .protocol_events
            .push(ProtocolEvent::MavlinkParameterBatch(ParameterBatchEvent {
                session_id: String::new(),
                peer_id: None,
                peer_addr: None,
                system_id: self.target.0,
                component_id: self.target.1,
                batch_id: self.id.clone(),
                state: self.phase.clone(),
                items: self.items.clone(),
                message,
                timestamp_ms: now_millis(),
            }));
    }
    fn write_id(&self) -> String {
        format!("{}:{}", self.id, self.index)
    }
    fn next(
        &mut self,
        client: &mut HammerClient,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        if self.index == self.items.len() {
            self.phase = "verifying".into();
            client.start(self.target, false, output)?;
        } else {
            self.phase = "writing".into();
            let item = &self.items[self.index];
            client.begin_write(&json!({ "parameterId": item.parameter_id, "value": item.value,
                "systemId": self.target.0, "componentId": self.target.1, "requestId": self.write_id() }), output)?;
            self.items[self.index].state = "writing".into();
        }
        self.emit(None, output);
        Ok(())
    }
}

impl MavlinkAdapter {
    fn parameter_batch_target_ready(
        &self,
        target: (u8, u8),
        purpose: BatchPurpose,
        now: u64,
    ) -> bool {
        self.parameters
            .heartbeats
            .get(&target)
            .is_some_and(|(armed, seen)| {
                (!armed || purpose == BatchPurpose::Tuning)
                    && now.saturating_sub(*seen) <= HEARTBEAT_MAX_AGE_MS
            })
    }
    pub(in crate::protocol::mavlink) fn start_parameter_batch(
        &mut self,
        payload: Option<&Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        if self.parameters.busy() {
            return Err("A parameter operation is already in progress".into());
        }
        let request: BatchRequest =
            serde_json::from_value(payload.ok_or("Missing parameter batch")?.clone())
                .map_err(|error| error.to_string())?;
        let target = (request.system_id, request.component_id);
        if target.0 == 0 || target.1 == 0 || self.parameters.hammer.target != target {
            return Err("Read the selected device before saving".into());
        }
        if !self.parameter_batch_target_ready(target, request.purpose, now_millis()) {
            return Err(request.purpose.heartbeat_error().into());
        }
        if request.batch_id.is_empty()
            || request.batch_id.len() > 128
            || request.writes.is_empty()
            || request.writes.len() > MAX_FIELDS
            || request.baseline.len() > MAX_FIELDS
        {
            return Err("Invalid parameter batch size or ID".into());
        }
        let client = &self.parameters.hammer;
        if request.metadata_hash.is_some() && request.metadata_hash != client.definition_hash {
            return Err(
                "Parameter definitions changed. Refresh before saving configuration.".into(),
            );
        }
        let baseline = request
            .baseline
            .iter()
            .map(|entry| Expected::prepare(client, entry))
            .collect::<Result<Vec<_>, _>>()?;
        let baseline_ids: HashSet<_> = baseline.iter().map(|entry| entry.id).collect();
        if baseline_ids.len() != baseline.len() {
            return Err("Duplicate baseline parameter ID".into());
        }
        let mut writes = request
            .writes
            .iter()
            .map(|entry| Expected::prepare(client, entry))
            .collect::<Result<Vec<_>, _>>()?;
        if request.purpose == BatchPurpose::Tuning {
            if let Some(entry) = writes.iter().find(|entry| !entry.runtime_tuning()) {
                return Err(format!(
                    "{} is not a supported runtime tuning parameter",
                    entry.name
                ));
            }
        }
        let write_ids: HashSet<_> = writes.iter().map(|entry| entry.id).collect();
        if write_ids.len() != writes.len() || !write_ids.is_subset(&baseline_ids) {
            return Err("Each write must have one baseline value".into());
        }
        writes.sort_by_key(|entry| {
            if entry.name == "motor.count" || entry.name == "servo.count" {
                let desired = values::decode(entry.kind, entry.count, entry.size, &entry.bytes)
                    .ok()
                    .and_then(|value| value.as_u64())
                    .unwrap_or(0);
                let previous = client
                    .records
                    .get(&entry.id)
                    .and_then(|record| record.value.as_u64())
                    .unwrap_or(0);
                (if desired < previous { 0 } else { 2 }, entry.id)
            } else {
                (1, entry.id)
            }
        });
        let items = writes
            .iter()
            .map(|entry| {
                Ok(ParameterBatchItem {
                    parameter_id: entry.id,
                    name: entry.name.clone(),
                    value: values::decode(entry.kind, entry.count, entry.size, &entry.bytes)?,
                    state: "pending".into(),
                    message: None,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let batch = ParameterBatch {
            id: request.batch_id,
            target,
            phase: "checking".into(),
            baseline,
            writes,
            items,
            index: 0,
            cancelled: false,
            metadata_hash: client.definition_hash.clone(),
            purpose: request.purpose,
        };
        let mut output = ProtocolOutput::new();
        self.parameters.hammer.start(target, false, &mut output)?;
        batch.emit(None, &mut output);
        self.parameters.batch = Some(batch);
        self.parameters.events.extend(output.protocol_events);
        Ok(output.pending_tx)
    }
    pub(in crate::protocol::mavlink) fn cancel_parameter_batch(
        &mut self,
        payload: Option<&Value>,
    ) -> Result<Vec<Vec<u8>>, String> {
        let id = payload
            .and_then(|value| value.get("batchId"))
            .and_then(Value::as_str)
            .ok_or("Missing batch ID")?;
        let batch = self
            .parameters
            .batch
            .as_mut()
            .ok_or("No parameter batch is running")?;
        if batch.id != id {
            return Err("The parameter batch has changed".into());
        }
        batch.cancelled = true;
        if batch.phase != "writing" {
            self.parameters.hammer.cancel();
        }
        Ok(vec![])
    }
    pub(in crate::protocol::mavlink) fn guard_parameter_batch(
        &mut self,
        now: u64,
        output: &mut ProtocolOutput,
    ) {
        let stop = self.parameters.batch.as_ref().is_some_and(|batch| {
            batch.phase != "verifying"
                && !self.parameter_batch_target_ready(batch.target, batch.purpose, now)
        });
        if !stop {
            return;
        }
        let mut batch = self.parameters.batch.take().unwrap();
        let message = format!(
            "Saving stopped: {}. Read current values before continuing.",
            batch.purpose.heartbeat_error()
        );
        if batch.phase == "writing" {
            batch.items[batch.index].state = "unconfirmed".into();
            batch.items[batch.index].message = Some(message.clone());
        }
        self.parameters.hammer.fail(message.clone(), true, output);
        batch.phase = "failed".into();
        batch.emit(Some(message), output);
    }
    pub(in crate::protocol::mavlink) fn advance_parameter_batch(
        &mut self,
        output: &mut ProtocolOutput,
    ) {
        let Some(mut batch) = self.parameters.batch.take() else {
            return;
        };
        let event = output
            .protocol_events
            .iter()
            .rev()
            .find_map(|event| match event {
                ProtocolEvent::MavlinkParameterActivity(event)
                    if event.protocol == "hammer"
                        && (event.system_id, event.component_id) == batch.target =>
                {
                    Some(event.clone())
                }
                _ => None,
            });
        let Some(event) = event else {
            self.parameters.batch = Some(batch);
            return;
        };
        if batch.cancelled
            && batch.phase != "writing"
            && matches!(event.state.as_str(), "ready" | "error")
        {
            batch.phase = "cancelled".into();
            batch.emit(
                Some("Save stopped. Acknowledged values remain saved.".into()),
                output,
            );
            return;
        }
        let mut terminal = false;
        let mut message = None;
        if batch.phase == "writing" {
            if event.request_id.as_deref() != Some(&batch.write_id()) || event.state == "writing" {
                self.parameters.batch = Some(batch);
                return;
            }
            let item = &mut batch.items[batch.index];
            item.state = event.state.clone();
            item.message = event.message.clone();
            if event.state == "saved" {
                batch.index += 1;
            } else {
                terminal = true;
                batch.phase = "failed".into();
                message = event.message;
            }
        } else if event.state == "ready" {
            if batch.phase == "checking" {
                if batch.metadata_hash != self.parameters.hammer.definition_hash {
                    terminal = true;
                    batch.phase = "failed".into();
                    message = Some("Parameter definitions or actuator capabilities changed. Review the refreshed configuration before saving.".into());
                } else if let Some(changed) = batch
                    .baseline
                    .iter()
                    .find(|entry| !entry.agrees(&self.parameters.hammer, &entry.bytes))
                {
                    terminal = true;
                    batch.phase = "failed".into();
                    message = Some(format!("{} changed on the device. Review the refreshed values before saving again.", changed.name));
                    if let Some(item) = batch
                        .items
                        .iter_mut()
                        .find(|item| item.parameter_id == changed.id)
                    {
                        item.state = "conflict".into();
                        item.message = message.clone();
                    }
                }
            } else {
                let mut mismatch = false;
                for (item, expected) in batch.items.iter_mut().zip(&batch.writes) {
                    if expected.agrees(&self.parameters.hammer, &expected.bytes) {
                        item.state = "verified".into();
                    } else {
                        mismatch = true;
                        item.state = "error".into();
                        item.message = Some("Readback does not match the saved value".into());
                    }
                }
                terminal = true;
                batch.phase = if mismatch { "failed" } else { "complete" }.into();
                if mismatch {
                    message = Some("Some parameters changed during verification".into());
                }
            }
        } else if matches!(event.state.as_str(), "error" | "unconfirmed") {
            terminal = true;
            batch.phase = "failed".into();
            message = event.message;
        } else {
            self.parameters.batch = Some(batch);
            return;
        }
        if !terminal && batch.cancelled {
            terminal = true;
            batch.phase = "cancelled".into();
            message = Some("Save stopped. Acknowledged values remain saved.".into());
        }
        if !terminal
            && batch.index < batch.items.len()
            && !self.parameter_batch_target_ready(batch.target, batch.purpose, now_millis())
        {
            terminal = true;
            batch.phase = "failed".into();
            message = Some(format!(
                "Saving stopped: {}.",
                batch.purpose.heartbeat_error()
            ));
        }
        if terminal {
            batch.emit(message, output);
        } else if let Err(error) = batch.next(&mut self.parameters.hammer, output) {
            batch.phase = "failed".into();
            batch.emit(Some(error), output);
        } else {
            self.parameters.batch = Some(batch);
        }
    }
}

#[cfg(test)]
#[path = "../../../../../test/rust/protocol/mavlink/hammer/batch.rs"]
mod tests;
