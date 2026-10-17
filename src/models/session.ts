// Serialized session contracts shared with src-tauri/src/session/types.rs.
// No Tauri or React runtime dependencies belong in this module.

export type SessionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'loading'
  | 'ready'
  | 'disconnecting'
  | 'error';

export type TransportConfig =
  | { kind: 'serial'; port: string; baudRate: number; }
  | { kind: 'tcp-client'; host: string; port: number; }
  | { kind: 'tcp-server'; host: string; port: number; }
  | {
    kind: 'udp';
    localHost: string;
    localPort: number;
    remoteHost?: string;
    remotePort?: number;
  }
  | { kind: 'file'; path: string; readOnly: boolean; };

/** Parser IDs and supported sources are supplied by the backend registry. */
export interface ParserConfig {
  id: string;
}

export interface ParserCapabilities {
  decodedView: boolean;
  numericChannels: boolean;
  protocolPanel: string | null;
  txTemplates: boolean;
  indexedPlot: boolean;
  messageHistory: boolean;
}

export interface ParserDescriptor {
  sourceKind: 'live' | 'file';
  fileExtensions: string[];
  id: string;
  displayName: string;
  capabilities: ParserCapabilities;
  defaultOptions?: Record<string, unknown>;
}

export interface BufferLimits {
  rawFrames?: number;
  decodedMessages?: number;
  logs?: number;
}

export interface SessionConnectionConfig {
  id: string;
  name: string;
  transport: TransportConfig;
  parser: ParserConfig;
}

/** Cache settings are frontend-owned and persisted with connection profiles. */
export interface SessionConfig extends SessionConnectionConfig { limits?: BufferLimits; }

// ---------------------------------------------------------------------------
// Event payloads
// ---------------------------------------------------------------------------

export interface SessionStatusEvent {
  sessionId: string;
  status: SessionStatus;
  message?: string;
}

export interface SessionRepeatSendEvent {
  sessionId: string;
  runId: number;
  status: 'started' | 'progress' | 'complete' | 'stopped' | 'error';
  sentCount: number;
  totalCount?: number;
  message?: string;
}

export interface RawFrameEvent {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  frameId: string;
  timestampMs: number;
  direction: 'rx' | 'tx';
  sizeBytes: number;
  textPreview: string | null;
  hexPreview: string;
  truncated: boolean;
}

export interface MavlinkShellOutput {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  shellId: string;
  sequence: number;
  data: number[];
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue; };

export type DecodedField =
  | { kind: 'number'; key: string; value: number | null; unit?: string; }
  | { kind: 'string'; key: string; value: string; }
  | { kind: 'boolean'; key: string; value: boolean; }
  | { kind: 'array'; key: string; value: JsonValue[]; };

export interface DecodedMessage {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  messageKey: string;
  messageName: string;
  timestampMs: number;
  fields: DecodedField[];
  meta?: Record<string, number | string | boolean | null>;
}

export interface ChannelDescriptor {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  channelKey: string;
  displayName: string;
  unit?: string;
  sourceMessageName?: string;
  sourceFieldKey?: string;
  tags?: string[];
}

export interface ChannelSample {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  timestampMs: number;
  channelKey: string;
  value: number;
}

export interface SessionPlotQueryRequest {
  sessionId: string;
  channelKeys: string[];
  startTimeUs?: number;
  endTimeUs?: number;
  targetPointsPerSeries: number;
}

export interface SessionMessageQueryRequest {
  sessionId: string;
  generation: number;
  messageKey: string;
  recordIndex?: number;
  timestampUs?: number;
}

export interface SessionMessageQueryResponse {
  message: DecodedMessage;
  recordIndex: number;
  recordCount: number;
  timestampUs: number;
  firstTimestampUs: number;
  lastTimestampUs: number;
}

export interface SessionPlotPoint {
  timestampUs: number;
  value: number;
}

export interface SessionPlotSeries {
  channelKey: string;
  totalSampleCount: number;
  visibleSampleCount: number;
  returnedSampleCount: number;
  exact: boolean;
  points: SessionPlotPoint[];
}

export interface SessionPlotQueryResponse {
  fullStartTimeUs: number;
  fullEndTimeUs: number;
  requestedStartTimeUs: number;
  requestedEndTimeUs: number;
  series: SessionPlotSeries[];
}

export interface SessionLogEntry {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  timestampMs: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface ProtocolCommandRequest {
  sessionId: string;
  generation?: number;
  peerId?: string;
  commandId: string;
  payload?: Record<string, unknown>;
}

export interface MavlinkParameterValue {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  name: string;
  value: number;
  paramType: string;
  paramIndex: number;
  paramCount: number;
  timestampMs: number;
  systemId: number;
  componentId: number;
}

export interface MavlinkAutopilotVersion {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  systemId: number;
  componentId: number;
  flightSwVersion: number;
  major: number;
  minor: number;
  patch: number;
  versionType: number;
  vendorId: number;
  productId: number;
  timestampMs: number;
}

export interface MavlinkParameterSetRequest {
  name: string;
  value: number;
  paramType: string;
  systemId?: number;
  componentId?: number;
}

export interface RemoteLogEntry {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  logId: number;
  fileName: string;
  sizeBytes: number;
  numLogs: number;
  lastLogNum: number;
  localPath?: string;
}

/** A complete catalog for one source; identity remains present when it is empty. */
export interface RemoteLogCatalogSnapshot {
  sessionId: string;
  peerId?: string;
  entries: RemoteLogEntry[];
}

export interface RemoteLogDownloadProgress {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  logId: number;
  state:
  | 'idle'
  | 'listing'
  | 'downloading'
  | 'retrying'
  | 'complete'
  | 'partial'
  | 'cancelled'
  | 'error';
  expectedSizeBytes: number;
  receivedSizeBytes: number;
  missingRanges: Array<{ start: number; end: number; }>;
  localPath?: string;
  message?: string;
}

export interface RemoteLogDeleteFailure {
  logId: number;
  errorCode?: number;
  message: string;
}

export interface RemoteLogDeleteProgress {
  sessionId: string;
  peerId?: string;
  peerAddr?: string;
  state: 'deleting' | 'refreshing' | 'complete' | 'partial' | 'error';
  totalCount: number;
  completedCount: number;
  currentLogId?: number;
  deletedLogIds: number[];
  failures: RemoteLogDeleteFailure[];
  message?: string;
}

export interface SessionPeerInfo {
  peerId: string;
  peerAddr: string;
  connected: boolean;
  connectedAtMs: number;
  disconnectedAtMs?: number;
  rxBytes: number;
  txBytes: number;
  lastRxMs?: number;
  lastTxMs?: number;
}

export interface SessionPeerSnapshotEvent {
  sessionId: string;
  peers: SessionPeerInfo[];
}

export interface SaveSessionArchiveResult {
  path: string;
  bytesWritten: number;
}

export interface LoadSessionArchiveResult {
  path: string;
  archiveJson: string;
}

export interface SessionArchiveDirectoryResult {
  path: string;
}

export interface DocumentPathInfo {
  exists: boolean;
  isFile: boolean;
}

export interface SessionRecoveryInfo {
  sessionId: string;
  path: string;
  modifiedAtMs: number;
  sizeBytes: number;
}

export interface AppRuntimeInfo {
  packageVersion: string;
  platform: string;
  architecture: string;
  appDataDir: string;
  documentsDir: string;
}

// ---------------------------------------------------------------------------
// Serial port discovery
// ---------------------------------------------------------------------------

export interface SerialPortInfo {
  name: string;
  port_type: string;
}
