//! The single boundary between protocol output and frontend events.
//! Parsers produce source-local data; this module attaches session/peer identity.

use crate::protocol::events::ProtocolEvent;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::{Channel, InvokeResponseBody};

use super::delivery::ConnectionFlow;
use super::sample_frame::{encode_frame, split_frames, SampleFrameHeader, SAMPLE_FRAME_LIMIT};
use super::types::{RemoteLogCatalogSnapshot, RemoteLogEntry, SessionStatus, SessionStatusEvent};
use crate::protocol::ProtocolOutput;
use crate::transport::TransportPeer;

const PARAMETER_BATCH_BYTES: usize = 512 * 1024;

fn parameter_batches<T: Serialize>(parameters: &[T]) -> Vec<&[T]> {
    let mut batches = Vec::new();
    let mut start = 0;
    let mut bytes = 2usize;
    for (index, parameter) in parameters.iter().enumerate() {
        let size = serde_json::to_vec(parameter)
            .map(|bytes| bytes.len() + 1)
            .unwrap_or(PARAMETER_BATCH_BYTES);
        if index > start
            && (bytes.saturating_add(size) > PARAMETER_BATCH_BYTES || index - start >= 256)
        {
            batches.push(&parameters[start..index]);
            start = index;
            bytes = 2;
        }
        bytes = bytes.saturating_add(size);
    }
    if start < parameters.len() {
        batches.push(&parameters[start..]);
    }
    batches
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LogParameterSnapshotChunk<'a> {
    session_id: &'a str,
    snapshot_id: &'a str,
    timestamp_us: &'a str,
    total_count: usize,
    offset: usize,
    parameters: &'a [super::types::LogParameterValue],
}

fn snapshot_chunks(
    snapshot: &super::types::LogParameterSnapshot,
) -> Vec<LogParameterSnapshotChunk<'_>> {
    let mut offset = 0;
    parameter_batches(&snapshot.parameters)
        .into_iter()
        .map(|parameters| {
            let chunk = LogParameterSnapshotChunk {
                session_id: &snapshot.session_id,
                snapshot_id: &snapshot.snapshot_id,
                timestamp_us: &snapshot.timestamp_us,
                total_count: snapshot.parameters.len(),
                offset,
                parameters,
            };
            offset += parameters.len();
            chunk
        })
        .collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionEvent<T> {
    session_id: String,
    generation: u64,
    name: String,
    payload: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    delivery_id: Option<u64>,
}

/// The frontend's single ordered stream of session events.
///
/// Tauri events reach the WebView as evaluated JavaScript source. One channel keeps
/// JSON events and binary sample frames in emission order, so a status change still
/// follows the samples before it, and large payloads move through the IPC protocol.
#[derive(Default)]
pub(crate) struct SessionEventStream(Mutex<Option<Channel<InvokeResponseBody>>>);

impl SessionEventStream {
    /// Replaces the previous subscriber, such as a reloaded page.
    pub(crate) fn subscribe(&self, channel: Channel<InvokeResponseBody>) {
        *self.0.lock().unwrap() = Some(channel);
    }

    fn send(&self, body: InvokeResponseBody) -> Result<(), String> {
        let channel = self.0.lock().unwrap().clone();
        channel
            .ok_or_else(|| "The frontend is not subscribed to session events".to_string())?
            .send(body)
            .map_err(|error| error.to_string())
    }
}

/// Every event from one worker carries the same connection generation.
#[derive(Clone)]
pub(super) struct SessionEmitter {
    stream: Arc<SessionEventStream>,
    session_id: String,
    generation: u64,
    pub(super) flow: ConnectionFlow,
}

impl SessionEmitter {
    pub(super) fn frame_id(&self, sequence: u64) -> String {
        format!("{}:{sequence}", self.generation)
    }
    pub(super) fn new(
        stream: Arc<SessionEventStream>,
        session_id: String,
        generation: u64,
        flow: ConnectionFlow,
    ) -> Self {
        Self {
            stream,
            session_id,
            generation,
            flow,
        }
    }

    pub(super) fn emit<T: Serialize + Clone>(&self, name: &str, payload: T) -> Result<(), String> {
        let control = name == "session-status";
        if !control && self.flow.stopped() {
            return Err("Session delivery stopped".into());
        }
        let delivery_id = (!control).then(|| self.flow.next_id());
        let serialized = serde_json::to_string(&SessionEvent {
            session_id: self.session_id.clone(),
            generation: self.generation,
            name: name.to_string(),
            payload,
            delivery_id,
        })
        .map_err(|error| self.flow.fail(error.to_string()))?;
        if let Some(id) = delivery_id {
            self.flow.reserve(id, serialized.len())?;
        }
        self.deliver(delivery_id, InvokeResponseBody::Json(serialized))
    }

    /// Sends one binary `session-channel-samples` frame.
    pub(super) fn emit_samples(
        &self,
        peer: Option<&TransportPeer>,
        channels: &[(&str, &[f64])],
    ) -> Result<(), String> {
        if self.flow.stopped() {
            return Err("Session delivery stopped".into());
        }
        let delivery_id = self.flow.next_id();
        let frame = encode_frame(
            &SampleFrameHeader {
                session_id: &self.session_id,
                generation: self.generation,
                delivery_id,
                peer,
            },
            channels,
        );
        self.flow.reserve(delivery_id, frame.len())?;
        self.deliver(Some(delivery_id), InvokeResponseBody::Raw(frame))
    }

    fn deliver(&self, delivery_id: Option<u64>, body: InvokeResponseBody) -> Result<(), String> {
        if let Err(error) = self.stream.send(body) {
            if let Some(id) = delivery_id {
                self.flow.release(id);
            }
            return Err(self.flow.fail(error));
        }
        Ok(())
    }
}

pub(super) fn scoped_peer_key(peer: Option<&TransportPeer>, key: &str) -> String {
    peer.map_or_else(
        || key.to_string(),
        |peer| format!("peer:{}:{}", peer.id, key),
    )
}

pub(super) fn catalog_snapshot(
    session_id: &str,
    peer: Option<&TransportPeer>,
    entries: Vec<RemoteLogEntry>,
) -> RemoteLogCatalogSnapshot {
    RemoteLogCatalogSnapshot {
        session_id: session_id.to_string(),
        peer_id: peer.map(|peer| peer.id.clone()),
        entries,
    }
}

fn emit<T: Serialize + Clone>(app: &SessionEmitter, name: &str, payload: T) {
    if let Err(error) = app.emit(name, payload) {
        log::warn!("Could not emit {name}: {error}");
    }
}

/// Returns generated outgoing frames to the worker, which owns transport I/O.
pub(super) fn emit_protocol_output(
    app: &SessionEmitter,
    session_id: &str,
    peer: Option<&TransportPeer>,
    mut output: ProtocolOutput,
) -> Vec<Vec<u8>> {
    // Moving the output through this boundary avoids cloning every sample and field.
    macro_rules! scope {
        ($items:expr) => {
            for item in &mut $items {
                item.session_id = session_id.to_string();
                item.peer_id = peer.map(|peer| peer.id.clone());
                item.peer_addr = peer.map(|peer| peer.addr.clone());
            }
        };
    }
    scope!(output.decoded_messages);
    scope!(output.new_channels);
    scope!(output.logs);

    for message in &mut output.decoded_messages {
        message.message_key = scoped_peer_key(peer, &message.message_key);
    }
    for channel in &mut output.new_channels {
        channel.channel_key = scoped_peer_key(peer, &channel.channel_key);
        if let Some(peer) = peer {
            channel.display_name = format!("{} {}", peer.id, channel.display_name);
        }
    }
    // Samples share their output's peer, so scope each channel once rather than each sample.
    let mut sample_series = std::mem::take(&mut output.channel_samples).into_series();
    for series in &mut sample_series {
        series.channel_key = scoped_peer_key(peer, &series.channel_key);
    }

    if !output.decoded_messages.is_empty() {
        emit(app, "session-decoded-messages", output.decoded_messages);
    }
    if !output.new_channels.is_empty() {
        emit(app, "session-channel-descriptors", output.new_channels);
    }
    for channels in split_frames(&sample_series, SAMPLE_FRAME_LIMIT) {
        if let Err(error) = app.emit_samples(peer, &channels) {
            log::warn!("Could not emit session-channel-samples: {error}");
        }
    }
    if !output.logs.is_empty() {
        emit(app, "session-logs", output.logs);
    }
    let mut parameters = Vec::new();
    let mut parameter_activity = Vec::new();
    let mut parameter_definitions = Vec::new();
    let mut parameter_batches_progress = Vec::new();
    let mut versions = Vec::new();
    let mut downloads = Vec::new();
    let mut deletions = Vec::new();
    let mut shell_output = Vec::new();
    let mut message_intervals = Vec::new();
    for event in output.protocol_events {
        match event {
            ProtocolEvent::LogParameterSnapshot(mut snapshot) => {
                snapshot.session_id = session_id.into();
                for chunk in snapshot_chunks(&snapshot) {
                    emit(app, "session-log-parameter-snapshot", chunk);
                }
            }
            ProtocolEvent::MavlinkParameter(value) => parameters.push(value),
            ProtocolEvent::MavlinkParameterActivity(value) => parameter_activity.push(value),
            ProtocolEvent::MavlinkParameterDefinitions(value) => parameter_definitions.push(value),
            ProtocolEvent::MavlinkParameterBatch(value) => parameter_batches_progress.push(value),
            ProtocolEvent::MavlinkAutopilotVersion(value) => versions.push(value),
            ProtocolEvent::MavlinkShellOutput(value) => shell_output.push(value),
            ProtocolEvent::MavlinkMessageInterval(value) => message_intervals.push(value),
            ProtocolEvent::RemoteLogDownload(value) => downloads.push(value),
            ProtocolEvent::RemoteLogDelete(value) => deletions.push(value),
            ProtocolEvent::RemoteLogCatalog(mut entries) => {
                scope!(entries);
                emit(
                    app,
                    "session-remote-log-catalog",
                    catalog_snapshot(session_id, peer, entries),
                );
            }
        }
    }
    scope!(parameters);
    scope!(parameter_activity);
    scope!(parameter_definitions);
    scope!(parameter_batches_progress);
    scope!(versions);
    scope!(downloads);
    scope!(deletions);
    scope!(shell_output);
    scope!(message_intervals);
    if !message_intervals.is_empty() {
        emit(app, "session-mavlink-message-interval", message_intervals);
    }
    if !shell_output.is_empty() {
        emit(app, "session-mavlink-shell-output", shell_output);
    }
    for batch in parameter_batches(&parameters) {
        emit(app, "session-mavlink-params", batch);
    }
    if !parameter_definitions.is_empty() {
        emit(
            app,
            "session-mavlink-param-definitions",
            parameter_definitions,
        );
    }
    if !parameter_activity.is_empty() {
        emit(app, "session-mavlink-param-activity", parameter_activity);
    }
    if !parameter_batches_progress.is_empty() {
        emit(
            app,
            "session-mavlink-param-batch",
            parameter_batches_progress,
        );
    }
    if !versions.is_empty() {
        emit(app, "session-mavlink-autopilot-versions", versions);
    }
    if !downloads.is_empty() {
        emit(app, "session-remote-log-download-progress", downloads);
    }
    if !deletions.is_empty() {
        emit(app, "session-remote-log-delete-progress", deletions);
    }
    output.pending_tx
}

pub(super) fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn emit_session_status(
    app_handle: &SessionEmitter,
    session_id: &str,
    status: SessionStatus,
    message: Option<String>,
) {
    let _ = app_handle.emit(
        "session-status",
        SessionStatusEvent {
            session_id: session_id.to_string(),
            status,
            message,
        },
    );
}

#[cfg(test)]
#[path = "../../../test/rust/session/events.rs"]
mod tests;
