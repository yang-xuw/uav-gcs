import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// ---------------------------------------------------------------------------
// Domain types (mirrors session/types.rs)
// ---------------------------------------------------------------------------

export type SessionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'loading'
  | 'ready'
  | 'disconnecting'
  | 'error';

export type TransportConfig =
  | { kind: 'serial'; port: string; baudRate: number }
  | { kind: 'tcp-client'; host: string; port: number }
  | { kind: 'tcp-server'; host: string; port: number }
  | {
      kind: 'udp';
      localHost: string;
      localPort: number;
      remoteHost?: string;
      remotePort?: number;
    }
  | { kind: 'file'; path: string; readOnly: boolean };

export type ParserConfig =
  | { id: 'raw'; options?: { textMode?: string } }
  | { id: 'terminal' }
  | { id: 'mavlink'; options?: { dialect?: string; allowV1?: boolean; allowV2?: boolean } }
  | { id: 'line-csv' }
  | { id: 'hlog'; options?: { strictHeader?: boolean } }
  | { id: 'ulg' }
  | { id: string; options?: Record<string, unknown> };

export interface ParserCapabilities {
  decodedView: boolean;
  numericChannels: boolean;
  protocolPanel: string | null;
  txTemplates: boolean;
}

export interface ParserDescriptor {
  id: string;
  displayName: string;
  capabilities: ParserCapabilities;
  defaultOptions?: Record<string, unknown>;
}

export interface BufferLimits {
  rawFrames?: number;
  decodedMessages?: number;
  logs?: number;
  numericSamplesPerChannel?: number;
}

export interface SessionConfig {
  id: string;
  name: string;
  transport: TransportConfig;
  parser: ParserConfig;
  limits?: BufferLimits;
}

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

export type DecodedField =
  | { kind: 'number'; key: string; value: number; unit?: string }
  | { kind: 'string'; key: string; value: string }
  | { kind: 'boolean'; key: string; value: boolean }
  | { kind: 'array'; key: string; value: Array<number | string | boolean> };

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
  missingRanges: Array<{ start: number; end: number }>;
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

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export function listSerialPorts(): Promise<SerialPortInfo[]> {
  return invoke('list_serial_ports');
}

export function listParsers(): Promise<ParserDescriptor[]> {
  return invoke('list_parsers');
}

export function createSession(config: SessionConfig): Promise<void> {
  return invoke('create_session', { config });
}

export function updateSession(config: SessionConfig): Promise<void> {
  return invoke('update_session', { config });
}

export function removeSession(sessionId: string): Promise<void> {
  return invoke('remove_session', { sessionId });
}

export function connectSession(sessionId: string): Promise<void> {
  return invoke('connect_session', { sessionId });
}

export function disconnectSession(sessionId: string): Promise<void> {
  return invoke('disconnect_session', { sessionId });
}

export function sendSessionText(sessionId: string, text: string): Promise<void> {
  return invoke('send_session_text', { sessionId, text });
}

export function sendSessionHex(sessionId: string, hex: string): Promise<void> {
  return invoke('send_session_hex', { sessionId, hex });
}

export function sendSessionBytes(sessionId: string, bytes: number[]): Promise<void> {
  return invoke('send_session_bytes', { sessionId, bytes });
}

export function startSessionRepeatSend(
  sessionId: string,
  bytes: number[],
  count: number,
  intervalMs: number,
  runId: number,
): Promise<void> {
  return invoke('start_session_repeat_send', {
    sessionId,
    bytes,
    count,
    intervalMs,
    runId,
  });
}

export function stopSessionRepeatSend(sessionId: string, runId: number): Promise<void> {
  return invoke('stop_session_repeat_send', { sessionId, runId });
}

export function sendSessionProtocolCommand(request: ProtocolCommandRequest): Promise<void> {
  return invoke('send_session_protocol_command', { request });
}

export function querySessionPlotData(
  request: SessionPlotQueryRequest,
): Promise<SessionPlotQueryResponse> {
  return invoke('query_session_plot_data', { request });
}

export function ensureSessionArchiveDirectory(): Promise<SessionArchiveDirectoryResult> {
  return invoke('ensure_session_archive_directory');
}

export function saveSessionArchive(
  path: string,
  archiveJson: string,
): Promise<SaveSessionArchiveResult> {
  return invoke('save_session_archive', { path, archiveJson });
}

export function loadSessionArchive(path: string): Promise<LoadSessionArchiveResult> {
  return invoke('load_session_archive', { path });
}

export function inspectDocumentPath(path: string): Promise<DocumentPathInfo> {
  return invoke('inspect_document_path', { path });
}

export function saveSessionRecovery(
  sessionId: string,
  archiveJson: string,
): Promise<SaveSessionArchiveResult> {
  return invoke('save_session_recovery', { sessionId, archiveJson });
}

export function listSessionRecoveries(): Promise<SessionRecoveryInfo[]> {
  return invoke('list_session_recoveries');
}

export function deleteSessionRecovery(sessionId: string): Promise<void> {
  return invoke('delete_session_recovery', { sessionId });
}

export function clearSessionRecoveries(): Promise<void> {
  return invoke('clear_session_recoveries');
}

export function saveDiagnosticsLog(path: string, content: string): Promise<void> {
  return invoke('save_diagnostics_log', { path, content });
}

export function getAppRuntimeInfo(): Promise<AppRuntimeInfo> {
  return invoke('get_app_runtime_info');
}

// ---------------------------------------------------------------------------
// Event listeners
// ---------------------------------------------------------------------------

export function onSessionStatus(
  callback: (event: SessionStatusEvent) => void,
): Promise<() => void> {
  return listen<SessionStatusEvent>('session-status', (e) => callback(e.payload));
}

export function onSessionRawFrames(
  callback: (events: RawFrameEvent[]) => void,
): Promise<() => void> {
  return listen<RawFrameEvent | RawFrameEvent[]>('session-raw-frames', (e) =>
    callback(Array.isArray(e.payload) ? e.payload : [e.payload]),
  );
}

export function onSessionRepeatSend(
  callback: (event: SessionRepeatSendEvent) => void,
): Promise<() => void> {
  return listen<SessionRepeatSendEvent>('session-repeat-send', (e) => callback(e.payload));
}

export function onSessionPeers(
  callback: (event: SessionPeerSnapshotEvent) => void,
): Promise<() => void> {
  return listen<SessionPeerSnapshotEvent>('session-peers', (e) => callback(e.payload));
}

export function onSessionDecodedMessages(
  callback: (events: DecodedMessage[]) => void,
): Promise<() => void> {
  return listen<DecodedMessage[]>('session-decoded-messages', (e) => callback(e.payload));
}

export function onSessionChannelDescriptors(
  callback: (events: ChannelDescriptor[]) => void,
): Promise<() => void> {
  return listen<ChannelDescriptor[]>('session-channel-descriptors', (e) => callback(e.payload));
}

export function onSessionChannelSamples(
  callback: (events: ChannelSample[]) => void,
): Promise<() => void> {
  return listen<ChannelSample[]>('session-channel-samples', (e) => callback(e.payload));
}

export function onSessionLogs(
  callback: (events: SessionLogEntry[]) => void,
): Promise<() => void> {
  return listen<SessionLogEntry | SessionLogEntry[]>('session-logs', (e) =>
    callback(Array.isArray(e.payload) ? e.payload : [e.payload]),
  );
}

export function onSessionMavlinkParams(
  callback: (events: MavlinkParameterValue[]) => void,
): Promise<() => void> {
  return listen<MavlinkParameterValue[]>('session-mavlink-params', (e) => callback(e.payload));
}

export function onSessionMavlinkAutopilotVersions(
  callback: (events: MavlinkAutopilotVersion[]) => void,
): Promise<() => void> {
  return listen<MavlinkAutopilotVersion[]>(
    'session-mavlink-autopilot-versions',
    (e) => callback(e.payload),
  );
}

// ---------------------------------------------------------------------------
// Remote log events
// ---------------------------------------------------------------------------

export function onSessionRemoteLogCatalog(
  callback: (events: RemoteLogEntry[]) => void,
): Promise<() => void> {
  return listen<RemoteLogEntry[]>('session-remote-log-catalog', (e) => callback(e.payload));
}

export function onSessionRemoteLogDownloadProgress(
  callback: (events: RemoteLogDownloadProgress[]) => void,
): Promise<() => void> {
  return listen<RemoteLogDownloadProgress[]>('session-remote-log-download-progress', (e) =>
    callback(e.payload),
  );
}

export function onSessionRemoteLogDeleteProgress(
  callback: (events: RemoteLogDeleteProgress[]) => void,
): Promise<() => void> {
  return listen<RemoteLogDeleteProgress[]>('session-remote-log-delete-progress', (e) =>
    callback(e.payload),
  );
}

// ---------------------------------------------------------------------------
// Remote log convenience wrappers
// ---------------------------------------------------------------------------

export function refreshMavlinkRemoteLogs(sessionId: string, peerId?: string): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId, commandId: 'mavlink.logs.refresh' });
}

export function downloadMavlinkRemoteLog(
  sessionId: string,
  logId: number,
  peerId?: string,
): Promise<void> {
  return sendSessionProtocolCommand({
    sessionId,
    peerId,
    commandId: 'mavlink.logs.download',
    payload: { logId },
  });
}

export function cancelMavlinkRemoteLogDownload(
  sessionId: string,
  peerId?: string,
): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId, commandId: 'mavlink.logs.cancel' });
}

export function deleteMavlinkRemoteLogs(
  sessionId: string,
  logIds: number[],
  peerId?: string,
): Promise<void> {
  return sendSessionProtocolCommand({
    sessionId,
    peerId,
    commandId: 'mavlink.logs.delete',
    payload: { logIds },
  });
}

export function refreshMavlinkParams(sessionId: string): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, commandId: 'mavlink.params.refresh' });
}

export function setMavlinkParam(
  sessionId: string,
  payload: MavlinkParameterSetRequest,
): Promise<void> {
  return sendSessionProtocolCommand({
    sessionId,
    commandId: 'mavlink.params.set',
    payload: payload as unknown as Record<string, unknown>,
  });
}
