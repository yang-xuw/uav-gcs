import { Channel, invoke } from '@tauri-apps/api/core';
import type { SessionDeliveryStats } from '../models/resources';
import type { SessionEvent } from '../models/sessionEvents';
import { decodeChannelSampleFrame } from './channelSampleFrame';
import { hammerParameterWireValue } from './mavlink/parameters/valueDraft';

import type {
  AppRuntimeInfo,
  DecodedMessage,
  DocumentPathInfo,
  MavlinkParameterSetRequest,
  ParserDescriptor,
  ProtocolCommandRequest,
  SaveSessionArchiveResult,
  SerialPortInfo,
  SessionArchiveDirectoryResult,
  SessionConfig,
  SessionMessageQueryRequest,
  SessionMessageQueryResponse,
  SessionRecoveryInfo,
} from '../models/session';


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
  const { id, name, transport, parser } = config;
  return invoke('create_session', { config: { id, name, transport, parser } });
}

export function updateSession(config: SessionConfig): Promise<void> {
  const { id, name, transport, parser } = config;
  return invoke('update_session', { config: { id, name, transport, parser } });
}

export function removeSession(sessionId: string): Promise<void> {
  return invoke('remove_session', { sessionId });
}

export function connectSession(sessionId: string, documentPath?: string): Promise<void> {
  return invoke('connect_session', { sessionId, ...(documentPath === undefined ? {} : { documentPath }) });
}

export function disconnectSession(sessionId: string): Promise<void> {
  return invoke('disconnect_session', { sessionId });
}

export function sendSessionBytes(sessionId: string, bytes: number[], generation?: number): Promise<void> {
  return invoke('send_session_bytes', { sessionId, bytes, generation });
}

export function startSessionRepeatSend(
  sessionId: string,
  bytes: number[],
  count: number,
  intervalMs: number,
  runId: number,
  generation?: number,
): Promise<void> {
  return invoke('start_session_repeat_send', {
    sessionId,
    bytes,
    count,
    intervalMs,
    runId,
    generation,
  });
}

export function stopSessionRepeatSend(sessionId: string, runId: number): Promise<void> {
  return invoke('stop_session_repeat_send', { sessionId, runId });
}

export function sendSessionProtocolCommand(request: ProtocolCommandRequest): Promise<void> {
  return invoke('send_session_protocol_command', { request });
}

export function querySessionMessage(request: SessionMessageQueryRequest): Promise<SessionMessageQueryResponse> {
  return invoke('query_session_message', { request });
}

export function ensureSessionArchiveDirectory(): Promise<SessionArchiveDirectoryResult> {
  return invoke('ensure_session_archive_directory');
}

export function beginSessionArchiveWrite(target: { path: string; } | { recoverySessionId: string; }): Promise<number> {
  return invoke('begin_session_archive_write', target);
}

export function appendDocumentWrite(writeId: number, chunk: string): Promise<void> {
  return invoke('append_document_write', { writeId, chunk });
}

export function finishDocumentWrite(writeId: number): Promise<SaveSessionArchiveResult> {
  return invoke('finish_document_write', { writeId });
}

export function abortDocumentWrite(writeId: number): Promise<void> {
  return invoke('abort_document_write', { writeId });
}

export async function loadSessionArchive(path: string): Promise<ArrayBuffer> {
  // Tauri's postMessage fallback can deliver raw responses as an array of bytes.
  const payload = await invoke<ArrayBuffer | number[]>('load_session_archive', { path });
  return Array.isArray(payload) ? Uint8Array.from(payload).buffer : payload;
}

export function inspectDocumentPath(path: string): Promise<DocumentPathInfo> {
  return invoke('inspect_document_path', { path });
}

export function revealDocumentLocation(path: string): Promise<void> {
  return invoke('reveal_document_location', { path });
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

export function readParameterProfileFile(path: string): Promise<string> {
  return invoke('read_parameter_profile', { path });
}

export function writeParameterProfileFile(path: string, content: string): Promise<void> {
  return invoke('write_parameter_profile', { path, content });
}

export function getAppRuntimeInfo(): Promise<AppRuntimeInfo> {
  return invoke('get_app_runtime_info');
}

interface SessionEventListener {
  onEvent: (event: SessionEvent) => void;
  onInvalidFrame?: (error: unknown) => void;
}

const sessionEventListeners = new Set<SessionEventListener>();
let sessionEventSubscription: Promise<void> | null = null;

function dispatchSessionEvent(message: SessionEvent | ArrayBuffer) {
  let event: SessionEvent;
  try {
    event = message instanceof ArrayBuffer ? decodeChannelSampleFrame(message) : message;
  } catch (error) {
    sessionEventListeners.forEach(listener => listener.onInvalidFrame?.(error));
    return;
  }
  sessionEventListeners.forEach(listener => listener.onEvent(event));
}

/**
 * Listens to the ordered native session event stream: JSON events plus binary
 * numeric sample frames. The page subscribes once; Rust releases credits held by
 * a replaced page when a reloaded page subscribes again.
 */
export async function onSessionEvent(
  onEvent: (event: SessionEvent) => void,
  onInvalidFrame?: (error: unknown) => void,
): Promise<() => void> {
  const listener = { onEvent, onInvalidFrame };
  sessionEventListeners.add(listener);
  sessionEventSubscription ??= invoke<void>('subscribe_session_events', {
    channel: new Channel<SessionEvent | ArrayBuffer>(dispatchSessionEvent),
  }).catch((error: unknown) => {
    sessionEventSubscription = null;
    throw error;
  });
  try {
    await sessionEventSubscription;
  } catch (error) {
    sessionEventListeners.delete(listener);
    throw error;
  }
  return () => { sessionEventListeners.delete(listener); };
}

export function acknowledgeSessionEvents(acknowledgements: { deliveryId: number; error?: string; }[], frontendCacheBytes?: number): Promise<void> {
  return invoke('acknowledge_session_events', { acknowledgements, frontendCacheBytes });
}

export function sessionDeliveryStats(frontendCacheBytes: number): Promise<SessionDeliveryStats> {
  return invoke('session_delivery_stats', { frontendCacheBytes });
}

// ---------------------------------------------------------------------------
// Remote log convenience wrappers
// ---------------------------------------------------------------------------

export interface RemoteLogTarget {
  generation: number;
  systemId?: number;
  componentId?: number;
  peerConnectedAtMs?: number;
  protocol?: 'ftp' | 'standard';
}

export function refreshMavlinkRemoteLogs(sessionId: string, peerId?: string, target?: RemoteLogTarget): Promise<void> {
  const { generation, ...payload } = target ?? {};
  return sendSessionProtocolCommand({ sessionId, peerId, generation, commandId: 'mavlink.logs.refresh', ...(target ? { payload } : {}) });
}

export function downloadMavlinkRemoteLog(
  sessionId: string,
  logId: number,
  peerId?: string,
  target?: RemoteLogTarget,
): Promise<void> {
  const { generation, ...address } = target ?? {};
  return sendSessionProtocolCommand({
    sessionId,
    peerId,
    commandId: 'mavlink.logs.download',
    generation,
    payload: { ...address, logId },
  });
}

export function cancelMavlinkRemoteLogDownload(
  sessionId: string,
  peerId?: string,
  target?: RemoteLogTarget & { logId?: number; },
): Promise<void> {
  const { generation, ...payload } = target ?? {};
  return sendSessionProtocolCommand({ sessionId, peerId, generation, commandId: 'mavlink.logs.cancel', ...(target ? { payload } : {}) });
}

export function deleteMavlinkRemoteLogs(
  sessionId: string,
  logIds: number[],
  peerId?: string,
  target?: RemoteLogTarget,
): Promise<void> {
  const { generation, ...address } = target ?? {};
  return sendSessionProtocolCommand({
    sessionId,
    peerId,
    commandId: 'mavlink.logs.delete',
    generation,
    payload: { ...address, logIds },
  });
}

interface ParameterRefreshAddress {
  systemId: number;
  componentId: number;
  requestId: string;
  peerConnectedAtMs?: number;
}

export function refreshMavlinkParams(sessionId: string, peerId?: string, target?: Partial<ParameterRefreshAddress> & { protocol?: 'auto' | 'standard' | 'hammer'; }, generation?: number): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId, generation, commandId: 'mavlink.params.refresh', ...(target ? { payload: target } : {}) });
}

export function cancelMavlinkParameterRefresh(sessionId: string, peerId?: string, target?: ParameterRefreshAddress, generation?: number): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId, generation, commandId: 'mavlink.params.cancel', ...(target ? { payload: { ...target } } : {}) });
}

export function setMavlinkParam(
  sessionId: string,
  payload: MavlinkParameterSetRequest,
  peerId?: string,
  generation?: number,
): Promise<void> {
  return sendSessionProtocolCommand({
    sessionId,
    peerId,
    generation,
    commandId: 'mavlink.params.set',
    payload: { ...payload, value: payload.protocol === 'hammer' ? hammerParameterWireValue(payload.value) : payload.value },
  });
}

export function saveParameterBatch(sessionId: string, target: { peerId?: string; systemId: number; componentId: number }, batchId: string,
  baseline: Array<{ parameterId: number; value: import('../models/parameters').ParameterValue }>,
  writes: Array<{ parameterId: number; value: import('../models/parameters').ParameterValue }>, metadataHash?: string, purpose?: 'configuration' | 'tuning',
  generation?: number): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId: target.peerId, generation, commandId: 'mavlink.params.batch',
    payload: { batchId, systemId: target.systemId, componentId: target.componentId,
      baseline: baseline.map(entry => ({ ...entry, value: hammerParameterWireValue(entry.value) })),
      writes: writes.map(entry => ({ ...entry, value: hammerParameterWireValue(entry.value) })),
      metadataHash, ...(purpose ? { purpose } : {}) } });
}
export function cancelParameterBatch(sessionId: string, peerId: string | undefined, batchId: string, generation?: number): Promise<void> {
  return sendSessionProtocolCommand({ sessionId, peerId, generation, commandId: 'mavlink.params.batch.cancel', payload: { batchId } });
}

export function beginMessageExport(path: string): Promise<number> {
  return invoke('begin_message_export', { path });
}

export interface MessageExportPage {
  records: { message: DecodedMessage; recordIndex: number; timestampUs: string; }[];
  recordCount: number;
}

export function queryMessageExportPage(request: SessionMessageQueryRequest): Promise<MessageExportPage> {
  return invoke('query_message_export_page', { request });
}
