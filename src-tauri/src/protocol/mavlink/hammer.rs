//! Generated product dialect and the sequential parameter client.
include!(concat!(env!("OUT_DIR"), "/hammer_module.rs"));
mod actuator_test;
pub(super) use actuator_test::ActuatorTest;
mod batch;
mod bulk;
pub(super) mod capabilities;
pub(super) use batch::ParameterBatch;
mod download;
mod metadata;
mod metadata_cache;
mod telemetry;
mod values;
mod write;

use super::*;
use dialect::{HAMMER_PARAM_REQUEST_DATA as Request, HAMMER_PARAM_RESPONSE_DATA as Response};
use num_traits::FromPrimitive;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    OnceLock,
};

const HOST_SYSTEM: u8 = 255;
const HOST_COMPONENT: u8 = 190;
const TIMEOUT_MS: u64 = 2000;
const INITIAL_READ_TIMEOUT_MS: u64 = 500;
const FIELDS: [u8; 8] = [1, 0, 4, 2, 3, 5, 6, 7];
const MAX_TEXT_BYTES: usize = 1024 * 1024;

fn next_request_id() -> u32 {
    static NEXT: OnceLock<AtomicU32> = OnceLock::new();
    NEXT.get_or_init(|| {
        AtomicU32::new(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as u32
                ^ std::process::id(),
        )
    })
    .fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone)]
struct Pending {
    request: Request,
    frame: Vec<u8>,
    sent_at: u64,
    attempts: u8,
    busy: bool,
}
struct Download {
    index: u16,
    field: usize,
    bytes: Vec<u8>,
    total_size: Option<u32>,
    current: Option<MavlinkParameterValueEvent>,
}
struct Write {
    parameter: u16,
    ui_id: String,
    bytes: Vec<u8>,
}

#[derive(Default)]
pub(super) struct HammerClient {
    target: (u8, u8),
    pending: Option<Pending>,
    download: Option<Download>,
    bulk: Option<bulk::BulkDownload>,
    cache: metadata_cache::MetadataCache,
    cancelled: bool,
    read_timeout_ms: Option<u64>,
    sequence: u8,
    write: Option<Write>,
    records: BTreeMap<u16, MavlinkParameterValueEvent>,
    count: u16,
    definition_hash: Option<String>,
    pub probing: bool,
    refresh_request_id: Option<String>,
}

impl HammerClient {
    pub fn busy(&self) -> bool {
        self.pending.is_some()
    }
    pub fn download_target(&self) -> Option<(u8, u8)> {
        (self.download.is_some() || self.bulk.is_some()).then_some(self.target)
    }
    pub fn retained_bytes(&self) -> usize {
        self.records
            .values()
            .map(|record| {
                512 + record.name.capacity()
                    + value_memory(&record.value)
                    + record.metadata.as_ref().map(value_memory).unwrap_or(0)
            })
            .sum::<usize>()
            + self.cache.retained_bytes()
            + self
                .bulk
                .as_ref()
                .map(|job| job.bytes.capacity())
                .unwrap_or(0)
            + self
                .download
                .as_ref()
                .map(|job| job.bytes.capacity())
                .unwrap_or(0)
    }
    fn status(
        &self,
        state: &str,
        message: Option<String>,
        request_id: Option<String>,
        parameter_id: Option<u16>,
        output: &mut ProtocolOutput,
    ) {
        output
            .protocol_events
            .push(ProtocolEvent::MavlinkParameterActivity(
                crate::session::types::MavlinkParameterActivityEvent {
                    session_id: String::new(),
                    peer_id: None,
                    peer_addr: None,
                    system_id: self.target.0,
                    component_id: self.target.1,
                    protocol: "hammer".into(),
                    state: state.into(),
                    received: self.records.len(),
                    total: self.count as usize,
                    message,
                    request_id: request_id.or_else(|| self.refresh_request_id.clone()),
                    parameter_id,
                    timestamp_ms: now_millis(),
                    transfer: self.bulk.as_ref().and_then(bulk::BulkDownload::progress),
                },
            ));
    }
    fn send(
        &mut self,
        operation: u8,
        field: u8,
        parameter: u16,
        offset: u32,
        data: &[u8],
        kind: u8,
        output: &mut ProtocolOutput,
    ) {
        let mut request = Request {
            request_id: next_request_id(),
            parameter,
            offset,
            target_system: self.target.0,
            target_component: self.target.1,
            operation: FromPrimitive::from_u8(operation).unwrap(),
            field: FromPrimitive::from_u8(field).unwrap(),
            mavtype: FromPrimitive::from_u8(kind).unwrap(),
            length: data.len() as u8,
            ..Default::default()
        };
        request.data[..data.len()].copy_from_slice(data);
        self.transmit(request, output);
    }
    fn transmit(&mut self, request: Request, output: &mut ProtocolOutput) {
        let mut raw = MAVLinkV2MessageRaw::new();
        raw.serialize_message(
            MavHeader {
                system_id: HOST_SYSTEM,
                component_id: HOST_COMPONENT,
                sequence: self.sequence,
            },
            &dialect::MavMessage::HAMMER_PARAM_REQUEST(request.clone()),
        );
        self.sequence = self.sequence.wrapping_add(1);
        let frame = raw.as_slice()[..12 + raw.payload_length() as usize].to_vec();
        output.pending_tx.push(frame.clone());
        self.pending = Some(Pending {
            request,
            frame,
            sent_at: now_millis(),
            attempts: 1,
            busy: false,
        });
    }
    pub fn start(
        &mut self,
        target: (u8, u8),
        probing: bool,
        refresh_request_id: Option<String>,
        output: &mut ProtocolOutput,
    ) -> Result<(), String> {
        if self.busy() {
            return Err("A parameter request is still pending".into());
        }
        let cache = std::mem::take(&mut self.cache);
        let read_timeout_ms = if self.target == target {
            self.read_timeout_ms
        } else {
            None
        };
        *self = Self {
            target,
            probing,
            refresh_request_id,
            cache,
            read_timeout_ms,
            sequence: self.sequence,
            ..Self::default()
        };
        self.bulk = Some(bulk::BulkDownload::default());
        self.status(
            "loading",
            Some("Checking parameter definitions".into()),
            None,
            None,
            output,
        );
        self.send(3, 0, 0, 0, &[], 0, output);
        Ok(())
    }
    fn start_legacy(&mut self, output: &mut ProtocolOutput) {
        self.definition_hash = None;
        output
            .protocol_events
            .push(ProtocolEvent::MavlinkParameterDefinitions(
                capabilities::missing(self.target),
            ));
        self.bulk = None;
        self.download = Some(Download {
            index: 0,
            field: 0,
            bytes: vec![],
            total_size: None,
            current: None,
        });
        self.status(
            "loading",
            Some("Reading parameters from legacy firmware".into()),
            None,
            None,
            output,
        );
        self.send(0, 1, 0, 0, &[], 0, output);
    }
    pub fn cancel(&mut self) {
        if self.download.is_some() || self.bulk.is_some() {
            self.cancelled = true;
        }
    }
    fn finish_cancel(&mut self, output: &mut ProtocolOutput) {
        self.pending = None;
        self.download = None;
        self.bulk = None;
        self.probing = false;
        self.cancelled = false;
        self.status(
            "ready",
            Some("Parameter download stopped".into()),
            None,
            None,
            output,
        );
    }
    fn fail(&mut self, message: String, unconfirmed: bool, output: &mut ProtocolOutput) {
        if let Some(write) = self.write.take() {
            self.status(
                if unconfirmed { "unconfirmed" } else { "error" },
                Some(message),
                Some(write.ui_id),
                Some(write.parameter),
                output,
            );
        } else {
            self.status("error", Some(message), None, None, output);
        }
        self.pending = None;
        self.download = None;
        self.bulk = None;
    }
    pub fn idle(&mut self, now: u64, output: &mut ProtocolOutput) -> bool {
        let Some(pending) = &mut self.pending else {
            return false;
        };
        let timeout = if self.write.is_some() {
            TIMEOUT_MS
        } else {
            self.read_timeout_ms.unwrap_or(INITIAL_READ_TIMEOUT_MS)
        };
        if now.saturating_sub(pending.sent_at) < timeout {
            return false;
        }
        if self.cancelled {
            self.finish_cancel(output);
            return false;
        }
        if self.probing && self.bulk.is_none() && pending.attempts >= 3 {
            self.pending = None;
            self.download = None;
            self.probing = false;
            return true;
        }
        if pending.attempts >= 3 {
            if pending.request.operation as u8 == 3 && !pending.busy {
                self.start_legacy(output);
                return false;
            }
            let uncertain = self.write.is_some() && !pending.busy;
            self.fail(if uncertain { "No SET acknowledgement. The value may have been saved; reconnect and read it before retrying.".into() }
                else { "Parameter request timed out or device remained busy".into() }, uncertain, output);
        } else {
            pending.attempts += 1;
            pending.sent_at = now;
            pending.busy = false;
            output.pending_tx.push(pending.frame.clone());
        }
        false
    }
    pub fn response(
        &mut self,
        response: &Response,
        header: &MavHeader,
        output: &mut ProtocolOutput,
    ) {
        let Some(pending) = self.pending.as_ref() else {
            return;
        };
        let request = &pending.request;
        if (header.system_id, header.component_id) != self.target
            || (response.target_system, response.target_component) != (HOST_SYSTEM, HOST_COMPONENT)
            || response.request_id != request.request_id
            || response.operation != request.operation
            || response.field != request.field
            || response.offset != request.offset
            || (matches!(request.operation as u8, 1 | 2)
                && response.parameter != request.parameter
                && response.result as u8 == 0)
        {
            return;
        }
        self.probing = false;
        let result = response.result as u8;
        if self.cancelled {
            self.finish_cancel(output);
            return;
        }
        if self.write.is_none() && !matches!(result, 5 | 8) {
            self.read_timeout_ms = Some(if pending.attempts == 1 && !pending.busy {
                now_millis()
                    .saturating_sub(pending.sent_at)
                    .saturating_mul(4)
                    .saturating_add(50)
                    .clamp(200, 2000)
            } else {
                (self.read_timeout_ms.unwrap_or(INITIAL_READ_TIMEOUT_MS) * 2).min(2000)
            });
        }
        if result == 8 || result == 5 && request.operation as u8 != 2 {
            let pending = self.pending.as_mut().unwrap();
            pending.busy = true;
            pending.sent_at = now_millis();
            return;
        }
        if self.write.is_some() {
            self.write_response(response, result, output);
            return;
        }
        let result = if self.bulk.is_some() {
            self.bulk_response(response, result, output)
        } else {
            self.read_response(response, result, output)
        };
        if let Err(message) = result {
            self.fail(message, false, output);
        }
    }
}

impl MavlinkAdapter {
    pub(in crate::protocol::mavlink) fn handle_hammer_packet(
        &mut self,
        frame: MavFrame<hammer::dialect::MavMessage>,
        output: &mut ProtocolOutput,
    ) {
        let header = frame.header();
        if let hammer::dialect::MavMessage::HAMMER_PARAM_RESPONSE(response) = &frame.msg {
            self.parameters.hammer.response(response, &header, output);
            self.advance_parameter_batch(output);
            output.decoded_messages.push(DecodedMessage {
                session_id: String::new(), peer_id: None, peer_addr: None, message_name: "HAMMER_PARAM_RESPONSE".into(),
                message_key: format!("HAMMER_PARAM_RESPONSE/{}/{}", header.system_id, header.component_id), timestamp_ms: now_millis(),
                fields: [ ("request_id", response.request_id as f64), ("parameter", response.parameter as f64),
                    ("operation", response.operation as u8 as f64), ("field", response.field as u8 as f64), ("result", response.result as u8 as f64),
                    ("offset", response.offset as f64), ("total_size", response.total_size as f64) ].into_iter()
                    .map(|(key, value)| DecodedField::Number { key: key.into(), value, unit: None }).collect(),
                meta: Some(serde_json::json!({ "messageId": frame.msg.message_id(), "systemId": header.system_id,
                    "componentId": header.component_id, "packetSequence": header.sequence })),
            });
        } else if let hammer::dialect::MavMessage::HAMMER_ACTUATOR_TEST_ACK(ack) = &frame.msg {
            self.handle_actuator_test_ack(ack, &header, output);
        } else {
            self.publish_hammer_telemetry(&frame, output);
        }
    }
}

fn result_message(result: u8) -> &'static str {
    match result {
        1 => "NOT_FOUND",
        2 => "INVALID_REQUEST",
        3 => "TYPE_MISMATCH",
        4 => "OUT_OF_RANGE",
        5 => "NOT_READY",
        6 => "STORAGE_ERROR",
        7 => "TOO_LARGE",
        8 => "BUSY",
        9 => "UNSUPPORTED",
        10 => "NO_FIELD",
        11 => "STALE_SNAPSHOT",
        _ => "Unknown result",
    }
}

pub(super) fn configure_cache(root: PathBuf) {
    metadata_cache::configure(root);
}

fn value_memory(value: &Value) -> usize {
    match value {
        Value::String(text) => text.capacity(),
        Value::Array(values) => {
            values.capacity() * std::mem::size_of::<Value>()
                + values.iter().map(value_memory).sum::<usize>()
        }
        Value::Object(values) => values
            .iter()
            .map(|(key, value)| 96 + key.capacity() + value_memory(value))
            .sum(),
        _ => 0,
    }
}

#[cfg(test)]
#[path = "../../../../test/rust/protocol/mavlink/hammer.rs"]
mod tests;
