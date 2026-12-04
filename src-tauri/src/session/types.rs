use serde::{Deserialize, Serialize};

/// A typed value from a log, without a live MAVLink target or write state.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogParameterValue {
    pub name: String,
    pub parameter_id: u16,
    pub protocol: &'static str,
    pub param_type: String,
    pub element_count: usize,
    pub value_size: usize,
    pub value: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogParameterSnapshot {
    pub session_id: String,
    /// File offset identifies snapshots even when they share a timestamp.
    pub snapshot_id: String,
    pub timestamp_us: String,
    pub parameters: Vec<LogParameterValue>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionStatus {
    Idle,
    Connecting,
    Connected,
    Loading,
    Ready,
    Disconnecting,
    Error,
}

// ---------------------------------------------------------------------------
// Transport configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransportConfig {
    #[serde(rename = "serial")]
    Serial {
        port: String,
        #[serde(rename = "baudRate", alias = "baud_rate")]
        baud_rate: u32,
    },
    #[serde(rename = "tcp-client")]
    TcpClient { host: String, port: u16 },
    #[serde(rename = "tcp-server")]
    TcpServer { host: String, port: u16 },
    #[serde(rename = "udp")]
    Udp {
        #[serde(rename = "localHost", alias = "local_host")]
        local_host: String,
        #[serde(rename = "localPort", alias = "local_port")]
        local_port: u16,
        #[serde(
            rename = "remoteHost",
            alias = "remote_host",
            skip_serializing_if = "Option::is_none"
        )]
        remote_host: Option<String>,
        #[serde(
            rename = "remotePort",
            alias = "remote_port",
            skip_serializing_if = "Option::is_none"
        )]
        remote_port: Option<u16>,
    },
    #[serde(rename = "file")]
    File {
        path: String,
        #[serde(
            rename = "readOnly",
            alias = "read_only",
            default = "default_file_read_only"
        )]
        read_only: bool,
    },
}

fn default_file_read_only() -> bool {
    true
}

// ---------------------------------------------------------------------------
// Parser configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "id", rename_all = "camelCase")]
pub enum ParserConfig {
    #[serde(rename = "raw")]
    Raw {
        #[serde(skip_serializing_if = "Option::is_none")]
        options: Option<RawParserOptions>,
    },
    #[serde(rename = "terminal")]
    Terminal,
    #[serde(rename = "mavlink")]
    Mavlink {
        #[serde(skip_serializing_if = "Option::is_none")]
        options: Option<MavlinkParserOptions>,
    },
    #[serde(rename = "hlog")]
    Hlog {
        #[serde(skip_serializing_if = "Option::is_none")]
        options: Option<HlogParserOptions>,
    },
    #[serde(untagged)]
    Custom {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        options: Option<serde_json::Value>,
    },
}

impl ParserConfig {
    pub fn id(&self) -> &str {
        match self {
            Self::Raw { .. } => "raw",
            Self::Terminal => "terminal",
            Self::Mavlink { .. } => "mavlink",
            Self::Hlog { .. } => "hlog",
            Self::Custom { id, .. } => id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ParserSourceKind {
    Live,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawParserOptions {
    pub text_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkParserOptions {
    pub dialect: Option<String>,
    pub allow_v1: Option<bool>,
    pub allow_v2: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HlogParserOptions {
    pub strict_header: Option<bool>,
}

// ---------------------------------------------------------------------------
// Parser capabilities and descriptor
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParserCapabilities {
    pub decoded_view: bool,
    pub numeric_channels: bool,
    pub protocol_panel: Option<String>,
    pub tx_templates: bool,
    pub message_history: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParserDescriptor {
    pub source_kind: ParserSourceKind,
    pub file_extensions: Vec<String>,
    pub id: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    pub capabilities: ParserCapabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_options: Option<serde_json::Value>,
}

// ---------------------------------------------------------------------------
// Session configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionConfig {
    pub id: String,
    pub name: String,
    pub transport: TransportConfig,
    pub parser: ParserConfig,
}

// ---------------------------------------------------------------------------
// Raw frame event
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RawFrameEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub frame_id: String,
    pub timestamp_ms: u64,
    pub direction: RawDirection,
    pub size_bytes: usize,
    pub text_preview: Option<String>,
    pub hex_preview: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RawDirection {
    Rx,
    Tx,
}

// ---------------------------------------------------------------------------
// Decoded message
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedMessage {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub message_key: String,
    pub message_name: String,
    pub timestamp_ms: u64,
    pub fields: Vec<DecodedField>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DecodedField {
    #[serde(rename = "number")]
    Number {
        key: String,
        value: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        unit: Option<String>,
    },
    #[serde(rename = "string")]
    String { key: String, value: String },
    #[serde(rename = "boolean")]
    Boolean { key: String, value: bool },
    #[serde(rename = "array")]
    Array {
        key: String,
        value: Vec<serde_json::Value>,
    },
}

// ---------------------------------------------------------------------------
// Channel descriptor and sample
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelDescriptor {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub channel_key: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_message_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_field_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelSample {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    /// Fractional milliseconds preserve microsecond source timestamps.
    pub timestamp_ms: f64,
    pub channel_key: String,
    pub value: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessageQueryRequest {
    pub session_id: String,
    pub generation: u64,
    pub message_key: String,
    pub record_index: Option<u64>,
    pub timestamp_us: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessageQueryResponse {
    pub message: DecodedMessage,
    pub record_index: u64,
    pub record_count: u64,
    pub timestamp_us: u64,
    pub first_timestamp_us: u64,
    pub last_timestamp_us: u64,
}

// ---------------------------------------------------------------------------
// Session log entry
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLogEntry {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub timestamp_ms: u64,
    pub level: LogLevel,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Info,
    Warn,
    Error,
}

// ---------------------------------------------------------------------------
// Protocol command
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolCommandRequest {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    pub command_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
}

// ---------------------------------------------------------------------------
// MAVLink parameters
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkShellOutputEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub shell_id: String,
    pub sequence: u64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MessageIntervalState {
    Pending,
    Accepted,
    Rejected,
    Unconfirmed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkMessageIntervalEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub system_id: u8,
    pub component_id: u8,
    pub message_id: u32,
    pub request_id: String,
    pub interval_us: i32,
    pub state: MessageIntervalState,
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available_after_ms: Option<u64>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkAutopilotVersionEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub system_id: u8,
    pub component_id: u8,
    pub flight_sw_version: u32,
    pub major: u8,
    pub minor: u8,
    pub patch: u8,
    pub version_type: u8,
    pub vendor_id: u16,
    pub product_id: u16,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkParameterValueEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub name: String,
    pub value: serde_json::Value,
    pub param_type: String,
    pub param_index: u16,
    pub param_count: u16,
    pub timestamp_ms: u64,
    pub system_id: u8,
    pub component_id: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameter_id: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_count: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_size: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkParameterTransferProgress {
    pub phase: String,
    pub received_bytes: usize,
    pub total_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkParameterActivityEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub system_id: u8,
    pub component_id: u8,
    pub protocol: String,
    pub state: String,
    pub received: usize,
    pub total: usize,
    pub message: Option<String>,
    pub request_id: Option<String>,
    pub parameter_id: Option<u16>,
    pub timestamp_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer: Option<MavlinkParameterTransferProgress>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterBatchItem {
    pub parameter_id: u16,
    pub name: String,
    pub value: serde_json::Value,
    pub state: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]
pub struct ActuatorPortCapability {
    pub id: u32,
    pub name: String,
    pub group: u32,
    pub protocols: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]
pub struct ActuatorGroupCapability {
    pub id: u32,
    pub shared_protocol: bool,
    pub shared_rate: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]
pub struct ActuatorCapabilityLimits {
    pub exclusive_ports: bool,
    pub max_dshot_channels: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]
pub struct ActuatorCapabilities {
    pub format_version: u32,
    pub ports: Vec<ActuatorPortCapability>,
    pub groups: Vec<ActuatorGroupCapability>,
    pub limits: ActuatorCapabilityLimits,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActuatorCapabilitiesReport {
    pub state: String,
    pub value: Option<ActuatorCapabilities>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MavlinkParameterDefinitionsEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub system_id: u8,
    pub component_id: u8,
    pub metadata_hash: Option<String>,
    pub actuator_capabilities: ActuatorCapabilitiesReport,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParameterBatchEvent {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub system_id: u8,
    pub component_id: u8,
    pub batch_id: String,
    pub state: String,
    pub items: Vec<ParameterBatchItem>,
    pub message: Option<String>,
    pub timestamp_ms: u64,
}

// ---------------------------------------------------------------------------
// Remote log (MAVLink SD log)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogEntry {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_id: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_id: Option<u8>,
    pub log_id: u32,
    pub file_name: String,
    pub size_bytes: u64,
    pub num_logs: u32,
    pub last_log_num: u32,
}

/// Complete catalog for a single source, including an explicitly empty catalog.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogCatalogSnapshot {
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    pub entries: Vec<RemoteLogEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogDownloadProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_id: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_id: Option<u8>,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub log_id: u32,
    pub state: RemoteLogDownloadState,
    pub expected_size_bytes: u64,
    pub received_size_bytes: u64,
    pub missing_ranges: Vec<ByteRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogDeleteFailure {
    pub log_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<u8>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLogDeleteProgress {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_id: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_id: Option<u8>,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub peer_addr: Option<String>,
    pub state: RemoteLogDeleteState,
    pub total_count: u32,
    pub completed_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_log_id: Option<u32>,
    pub deleted_log_ids: Vec<u32>,
    pub failures: Vec<RemoteLogDeleteFailure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteLogDeleteState {
    Deleting,
    Refreshing,
    Complete,
    Partial,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteLogDownloadState {
    Idle,
    Listing,
    Downloading,
    Retrying,
    Complete,
    Partial,
    Cancelled,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

// ---------------------------------------------------------------------------
// Session status event (for the session-status event)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStatusEvent {
    pub session_id: String,
    pub status: SessionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

// ---------------------------------------------------------------------------
// Peer status event
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPeerSnapshotEvent {
    pub session_id: String,
    pub peers: Vec<SessionPeerInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPeerInfo {
    pub peer_id: String,
    pub peer_addr: String,
    pub connected: bool,
    pub connected_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disconnected_at_ms: Option<u64>,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_rx_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_tx_ms: Option<u64>,
}

// ---------------------------------------------------------------------------
// Repeat send event
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RepeatSendStatus {
    Started,
    Progress,
    Complete,
    Stopped,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRepeatSendEvent {
    pub session_id: String,
    pub run_id: u64,
    pub status: RepeatSendStatus,
    pub sent_count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[cfg(test)]
#[path = "../../../test/rust/session/types.rs"]
mod tests;
