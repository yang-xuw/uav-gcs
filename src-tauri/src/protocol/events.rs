//! Explicit protocol business events, separate from generic decoded telemetry.
use crate::session::types::{
    MavlinkAutopilotVersionEvent, MavlinkParameterActivityEvent, MavlinkParameterValueEvent,
    MavlinkShellOutputEvent, ParameterBatchEvent, RemoteLogDeleteProgress,
    RemoteLogDownloadProgress, RemoteLogEntry,
};

#[derive(Debug)]
pub enum ProtocolEvent {
    LogParameterSnapshot(crate::session::types::LogParameterSnapshot),
    MavlinkAutopilotVersion(MavlinkAutopilotVersionEvent),
    MavlinkParameter(MavlinkParameterValueEvent),
    MavlinkParameterActivity(MavlinkParameterActivityEvent),
    MavlinkParameterBatch(ParameterBatchEvent),
    MavlinkParameterDefinitions(crate::session::types::MavlinkParameterDefinitionsEvent),
    MavlinkShellOutput(MavlinkShellOutputEvent),
    MavlinkMessageInterval(crate::session::types::MavlinkMessageIntervalEvent),
    /// A snapshot is meaningful even when it contains zero entries.
    RemoteLogCatalog(Vec<RemoteLogEntry>),
    RemoteLogDownload(RemoteLogDownloadProgress),
    RemoteLogDelete(RemoteLogDeleteProgress),
}
