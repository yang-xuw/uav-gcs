//! Explicit protocol business events, separate from generic decoded telemetry.
use crate::session::types::{
    MavlinkAutopilotVersionEvent, MavlinkParameterValueEvent, MavlinkShellOutputEvent,
    RemoteLogDeleteProgress, RemoteLogDownloadProgress, RemoteLogEntry,
};

#[derive(Debug)]
pub enum ProtocolEvent {
    MavlinkAutopilotVersion(MavlinkAutopilotVersionEvent),
    MavlinkParameter(MavlinkParameterValueEvent),
    MavlinkShellOutput(MavlinkShellOutputEvent),
    /// A snapshot is meaningful even when it contains zero entries.
    RemoteLogCatalog(Vec<RemoteLogEntry>),
    RemoteLogDownload(RemoteLogDownloadProgress),
    RemoteLogDelete(RemoteLogDeleteProgress),
}
