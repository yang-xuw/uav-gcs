import { create } from 'zustand';
import type {
  ChannelDescriptor,
  ChannelSample,
  DecodedMessage,
  MavlinkAutopilotVersion,
  MavlinkParameterValue,
  ParserCapabilities,
  ParserDescriptor,
  RawFrameEvent,
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  RemoteLogEntry,
  SessionRepeatSendEvent,
  SessionConfig,
  SessionLogEntry,
  SessionPeerInfo,
  SessionStatus,
  SessionStatusEvent,
} from '../services/SessionBridge';
import type { PlotChartConfig } from '../components/session/PlotChartPanel';
import type {
  MavlinkToolPanelTabId,
  SessionPanelTabId,
} from '../models/sessionWorkspace';
import { appendAppLog } from './useAppLogStore';

// ---------------------------------------------------------------------------
// Buffer limits
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_RAW_FRAMES = 10000;
export const MIN_RAW_FRAMES = 100;
export const MAX_RAW_FRAMES = 100000;
export const DEFAULT_MAX_SAMPLES_PER_CHANNEL = 5000000;
export const MIN_SAMPLES_PER_CHANNEL = 100;
export const MAX_SAMPLES_PER_CHANNEL = 5000000;
const MAX_LOGS = 500;

export function normalizeChannelSampleLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_SAMPLES_PER_CHANNEL;
  return Math.min(
    MAX_SAMPLES_PER_CHANNEL,
    Math.max(
      MIN_SAMPLES_PER_CHANNEL,
      Math.trunc(value ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL),
    ),
  );
}

// Decoded constants (Phase 4).
export const RATE_WINDOW_MS = 5000;
export const RATE_DECAY_REFRESH_MS = 250;
const MAX_RATE_TIMESTAMPS_PER_GROUP = 5000;
const MAX_DECODED_GROUPS = 500;
const MAVLINK_SEQUENCE_MODULO = 256;
const MAVLINK_FORWARD_GAP_LIMIT = 128;

function appendBounded<T>(current: T[], incoming: T[], maxLength: number): T[] {
  const combinedLength = current.length + incoming.length;
  const retainedLength = Math.min(combinedLength, maxLength);
  const droppedLength = combinedLength - retainedLength;
  const currentStart = Math.min(droppedLength, current.length);
  const incomingStart = Math.max(0, droppedLength - current.length);
  const next = new Array<T>(retainedLength);
  let nextIndex = 0;

  for (let index = currentStart; index < current.length; index += 1) {
    next[nextIndex] = current[index];
    nextIndex += 1;
  }
  for (let index = incomingStart; index < incoming.length; index += 1) {
    next[nextIndex] = incoming[index];
    nextIndex += 1;
  }

  return next;
}

function appendRecentTimestamps(
  current: number[],
  incoming: number[],
  cutoff: number,
): number[] {
  const retained = current.filter((timestamp) => timestamp > cutoff);
  for (const timestamp of incoming) {
    if (timestamp > cutoff) retained.push(timestamp);
  }
  return retained.slice(-MAX_RATE_TIMESTAMPS_PER_GROUP);
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function decodedMessageCountDelta(message: DecodedMessage): number {
  const hlogRecordCount = message.meta?.hlogRecordCount;
  if (
    message.messageKey.startsWith('hlog.')
    && typeof hlogRecordCount === 'number'
    && Number.isFinite(hlogRecordCount)
  ) {
    return Math.max(1, Math.trunc(hlogRecordCount));
  }
  return 1;
}

function decodedMetaNumber(message: DecodedMessage, key: string): number | null {
  const value = message.meta?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function decodedFieldValue(message: DecodedMessage, key: string): string | number | boolean | null {
  const field = message.fields.find((item) => item.key === key);
  if (!field) return null;
  switch (field.kind) {
    case 'number':
      return field.value;
    case 'string':
      return field.value;
    case 'boolean':
      return field.value;
    case 'array':
      return JSON.stringify(field.value);
    default:
      return null;
  }
}

function decodedFieldString(message: DecodedMessage, key: string): string | null {
  const value = decodedFieldValue(message, key);
  if (value == null) return null;
  return String(value);
}

function heartbeatArmed(message: DecodedMessage): boolean {
  const baseMode = decodedFieldValue(message, 'base_mode');
  if (typeof baseMode === 'number') {
    return (Math.trunc(baseMode) & 128) !== 0;
  }
  if (typeof baseMode === 'string') {
    return baseMode.includes('MAV_MODE_FLAG_SAFETY_ARMED');
  }
  return false;
}

function heartbeatSummary(message: DecodedMessage): MavlinkHeartbeatSummary | undefined {
  if (message.messageName.toUpperCase() !== 'HEARTBEAT') return undefined;
  return {
    armed: heartbeatArmed(message),
    vehicleType: decodedFieldString(message, 'mavtype') ?? decodedFieldString(message, 'type'),
    autopilot: decodedFieldString(message, 'autopilot'),
    baseMode: decodedFieldString(message, 'base_mode'),
    customMode: decodedFieldString(message, 'custom_mode'),
    systemStatus: decodedFieldString(message, 'system_status'),
    lastSeenMs: message.timestampMs,
  };
}

function mavlinkSourceKey(
  message: DecodedMessage,
  systemId: number,
  componentId: number,
): string {
  return `${message.peerId ?? 'local'}:${systemId}/${componentId}`;
}

export function mavlinkParamKey(param: MavlinkParameterValue): string {
  return `${param.peerId ?? 'local'}:${param.systemId}/${param.componentId}:${param.name}`;
}

export function mavlinkAutopilotVersionKey(version: MavlinkAutopilotVersion): string {
  return `${version.peerId ?? 'local'}:${version.systemId}/${version.componentId}`;
}

function mavlinkSequenceDelta(
  previousSequence: number | null,
  currentSequence: number,
): { missingPackets: number; sequenceGap: number; sequenceReset: number } {
  if (previousSequence == null) {
    return { missingPackets: 0, sequenceGap: 0, sequenceReset: 0 };
  }

  const expected = (previousSequence + 1) % MAVLINK_SEQUENCE_MODULO;
  if (currentSequence === expected) {
    return { missingPackets: 0, sequenceGap: 0, sequenceReset: 0 };
  }

  const forwardGap =
    (currentSequence - expected + MAVLINK_SEQUENCE_MODULO) % MAVLINK_SEQUENCE_MODULO;
  if (forwardGap > 0 && forwardGap <= MAVLINK_FORWARD_GAP_LIMIT) {
    return { missingPackets: forwardGap, sequenceGap: 1, sequenceReset: 0 };
  }

  return { missingPackets: 0, sequenceGap: 0, sequenceReset: 1 };
}

function summarizeMavlinkSources(
  sources: Record<string, MavlinkSourceStats>,
): Omit<MavlinkProtocolStats, 'sources'> {
  let totalPackets = 0;
  let totalMissingPackets = 0;
  let totalSequenceGaps = 0;
  let totalSequenceResets = 0;

  for (const source of Object.values(sources)) {
    totalPackets += source.packetCount;
    totalMissingPackets += source.missingPackets;
    totalSequenceGaps += source.sequenceGaps;
    totalSequenceResets += source.sequenceResets;
  }

  return {
    totalPackets,
    totalMissingPackets,
    totalSequenceGaps,
    totalSequenceResets,
  };
}

function clearMavlinkProtocolStats(
  current: MavlinkProtocolStats | undefined,
  peerId: string | null | undefined,
): MavlinkProtocolStats {
  if (!peerId || !current) return EMPTY_MAVLINK_PROTOCOL_STATS;

  const sources = Object.fromEntries(
    Object.entries(current.sources).filter(([, source]) =>
      !matchesPeerFilter(source.peerId, peerId),
    ),
  );

  return {
    sources,
    ...summarizeMavlinkSources(sources),
  };
}

interface MavlinkSourceStatsDraft {
  sourceKey: string;
  peerId?: string;
  peerAddr?: string;
  systemId: number;
  componentId: number;
  packetCount: number;
  messageTypeKeys: Set<string>;
  lastMessageName: string;
  lastMessageId: number;
  lastSequence: number | null;
  missingPackets: number;
  sequenceGaps: number;
  sequenceResets: number;
  lastSeenMs: number;
  recentTimestamps: number[];
  heartbeat?: MavlinkHeartbeatSummary;
}

function createMavlinkSourceStatsDraft(
  sourceKey: string,
  systemId: number,
  componentId: number,
  existing?: MavlinkSourceStats,
): MavlinkSourceStatsDraft {
  return {
    sourceKey,
    peerId: existing?.peerId,
    peerAddr: existing?.peerAddr,
    systemId,
    componentId,
    packetCount: existing?.packetCount ?? 0,
    messageTypeKeys: new Set(existing?.messageTypeKeys ?? []),
    lastMessageName: existing?.lastMessageName ?? '',
    lastMessageId: existing?.lastMessageId ?? 0,
    lastSequence: existing?.lastSequence ?? null,
    missingPackets: existing?.missingPackets ?? 0,
    sequenceGaps: existing?.sequenceGaps ?? 0,
    sequenceResets: existing?.sequenceResets ?? 0,
    lastSeenMs: existing?.lastSeenMs ?? 0,
    recentTimestamps: existing?.recentTimestamps.slice() ?? [],
    heartbeat: existing?.heartbeat,
  };
}

function finalizeMavlinkSourceStatsDraft(
  draft: MavlinkSourceStatsDraft,
): MavlinkSourceStats {
  const cutoff = draft.lastSeenMs - RATE_WINDOW_MS;
  return {
    sourceKey: draft.sourceKey,
    peerId: draft.peerId,
    peerAddr: draft.peerAddr,
    systemId: draft.systemId,
    componentId: draft.componentId,
    packetCount: draft.packetCount,
    messageTypeKeys: [...draft.messageTypeKeys].sort(),
    lastMessageName: draft.lastMessageName,
    lastMessageId: draft.lastMessageId,
    lastSequence: draft.lastSequence,
    missingPackets: draft.missingPackets,
    sequenceGaps: draft.sequenceGaps,
    sequenceResets: draft.sequenceResets,
    lastSeenMs: draft.lastSeenMs,
    recentTimestamps: draft.recentTimestamps
      .filter((timestamp) => timestamp > cutoff)
      .slice(-MAX_RATE_TIMESTAMPS_PER_GROUP),
    heartbeat: draft.heartbeat,
  };
}

function updateMavlinkProtocolStatsBatch(
  current: MavlinkProtocolStats,
  messages: DecodedMessage[],
): MavlinkProtocolStats {
  if (messages.length === 0) {
    return current;
  }

  const drafts: Record<string, MavlinkSourceStatsDraft> = {};
  let totalPackets = current.totalPackets;
  let totalMissingPackets = current.totalMissingPackets;
  let totalSequenceGaps = current.totalSequenceGaps;
  let totalSequenceResets = current.totalSequenceResets;
  let changed = false;

  for (const message of messages) {
    const systemId = decodedMetaNumber(message, 'systemId');
    const componentId = decodedMetaNumber(message, 'componentId');
    const messageId = decodedMetaNumber(message, 'messageId');
    const packetSequence =
      decodedMetaNumber(message, 'packetSequence') ?? decodedMetaNumber(message, 'sequence');

    if (
      systemId == null
      || componentId == null
      || packetSequence == null
      || messageId == null
    ) {
      continue;
    }

    const normalizedSystemId = Math.trunc(systemId);
    const normalizedComponentId = Math.trunc(componentId);
    const normalizedSequence =
      ((Math.trunc(packetSequence) % MAVLINK_SEQUENCE_MODULO) + MAVLINK_SEQUENCE_MODULO)
      % MAVLINK_SEQUENCE_MODULO;
    const sourceKey = mavlinkSourceKey(message, normalizedSystemId, normalizedComponentId);
    const draft = drafts[sourceKey] ?? createMavlinkSourceStatsDraft(
      sourceKey,
      normalizedSystemId,
      normalizedComponentId,
      current.sources[sourceKey],
    );
    drafts[sourceKey] = draft;

    const sequenceDelta = mavlinkSequenceDelta(draft.lastSequence, normalizedSequence);
    const normalizedMessageId = Math.trunc(messageId);
    draft.peerId = message.peerId;
    draft.peerAddr = message.peerAddr;
    draft.packetCount += 1;
    draft.messageTypeKeys.add(`${normalizedMessageId}:${message.messageName}`);
    draft.lastMessageName = message.messageName;
    draft.lastMessageId = normalizedMessageId;
    draft.lastSequence = normalizedSequence;
    draft.missingPackets += sequenceDelta.missingPackets;
    draft.sequenceGaps += sequenceDelta.sequenceGap;
    draft.sequenceResets += sequenceDelta.sequenceReset;
    draft.lastSeenMs = message.timestampMs;
    draft.recentTimestamps.push(message.timestampMs);
    draft.heartbeat = heartbeatSummary(message) ?? draft.heartbeat;

    totalPackets += 1;
    totalMissingPackets += sequenceDelta.missingPackets;
    totalSequenceGaps += sequenceDelta.sequenceGap;
    totalSequenceResets += sequenceDelta.sequenceReset;
    changed = true;
  }

  if (!changed) {
    return current;
  }

  const sources = { ...current.sources };
  for (const draft of Object.values(drafts)) {
    sources[draft.sourceKey] = finalizeMavlinkSourceStatsDraft(draft);
  }

  return {
    sources,
    totalPackets,
    totalMissingPackets,
    totalSequenceGaps,
    totalSequenceResets,
  };
}

// Stable empty references for Zustand selectors. Returning freshly allocated
// objects/arrays from selectors causes rerender loops with React 19 +
// Zustand 5.
export const EMPTY_RAW_FRAMES: RawFrameEvent[] = [];
export const EMPTY_DECODED_GROUPS: Record<string, DecodedMessageGroup> = {};
export const EMPTY_MAVLINK_PARAMS: Record<string, MavlinkParameterValue> = {};
export const EMPTY_MAVLINK_AUTOPILOT_VERSIONS: Record<
  string,
  MavlinkAutopilotVersion
> = {};
export const EMPTY_MAVLINK_PROTOCOL_STATS: MavlinkProtocolStats = {
  sources: {},
  totalPackets: 0,
  totalMissingPackets: 0,
  totalSequenceGaps: 0,
  totalSequenceResets: 0,
};
export const EMPTY_CHANNEL_DESCRIPTORS: ChannelDescriptor[] = [];
export const EMPTY_CHANNEL_SAMPLES: Record<string, ChannelSample[]> = {};
export const EMPTY_LOGS: SessionLogEntry[] = [];
export const EMPTY_REMOTE_LOG_CATALOG: RemoteLogEntry[] = [];
export const EMPTY_SESSION_PEERS: SessionPeerInfo[] = [];

export type PlotLayoutMode = 'list' | 'grid';

export interface PlotPanelUiState {
  charts: PlotChartConfig[];
  clearEpoch: number;
  layoutMode: PlotLayoutMode;
  columnSplitPercent: number;
  flightOverviewApplied?: boolean;
}

export const EMPTY_PLOT_PANEL_UI_STATE: PlotPanelUiState = {
  charts: [],
  clearEpoch: 0,
  layoutMode: 'list',
  columnSplitPercent: 50,
  flightOverviewApplied: false,
};

export function pausePlotUiCharts(ui: PlotPanelUiState): PlotPanelUiState {
  if (ui.charts.length === 0) {
    return ui;
  }
  let changed = false;
  const charts = ui.charts.map((chart) => {
    const viewState = chart.viewState ?? {
      x: null,
      y: null,
      xManuallyAdjusted: false,
    };
    const shouldResetX = viewState.x !== null || viewState.xManuallyAdjusted;
    if (chart.paused && !shouldResetX) return chart;

    changed = true;
    return {
      ...chart,
      paused: true,
      viewState: {
        ...viewState,
        x: null,
        xManuallyAdjusted: false,
      },
    };
  });

  if (!changed) return ui;
  return {
    ...ui,
    charts,
  };
}

type PlotPanelUiUpdater = (
  current: PlotPanelUiState,
) => PlotPanelUiState;

// ---------------------------------------------------------------------------
// Decoded message group (for rate calculation and detail display)
// ---------------------------------------------------------------------------

export interface DecodedMessageGroup {
  messageKey: string;
  messageName: string;
  count: number;
  lastMessage: DecodedMessage;
  lastSeenMs: number;
  recentTimestamps: number[];
}

export interface MavlinkHeartbeatSummary {
  armed: boolean;
  vehicleType?: string | null;
  autopilot?: string | null;
  baseMode?: string | null;
  customMode?: string | null;
  systemStatus?: string | null;
  lastSeenMs: number;
}

export interface MavlinkSourceStats {
  sourceKey: string;
  peerId?: string;
  peerAddr?: string;
  systemId: number;
  componentId: number;
  packetCount: number;
  messageTypeKeys: string[];
  lastMessageName: string;
  lastMessageId: number;
  lastSequence: number | null;
  missingPackets: number;
  sequenceGaps: number;
  sequenceResets: number;
  lastSeenMs: number;
  recentTimestamps: number[];
  heartbeat?: MavlinkHeartbeatSummary;
}

export interface MavlinkProtocolStats {
  sources: Record<string, MavlinkSourceStats>;
  totalPackets: number;
  totalMissingPackets: number;
  totalSequenceGaps: number;
  totalSequenceResets: number;
}

export interface PendingMavlinkParameterWrite {
  requestId: string;
  name: string;
  value: number;
  baselineTimestampMs: number;
}

export const EMPTY_PENDING_MAVLINK_PARAM_WRITES: Record<
  string,
  PendingMavlinkParameterWrite
> = {};

function mavlinkParamValuesClose(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
}

function formatMavlinkParamValue(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return value.toString();
  return Number(value.toPrecision(8)).toString();
}

// ---------------------------------------------------------------------------
// Session store state
// ---------------------------------------------------------------------------

interface SessionState {
  // Session definitions
  sessionsById: Record<string, SessionConfig>;
  sessionOrder: string[];
  activeSessionId: string | null;

  // Parser registry
  parserDescriptors: ParserDescriptor[];

  // Runtime state
  sessionStatusById: Record<string, SessionStatus>;

  // Data buffers
  rawFramesBySession: Record<string, RawFrameEvent[]>;
  decodedGroupsBySession: Record<string, Record<string, DecodedMessageGroup>>;
  mavlinkAutopilotVersionsBySession: Record<
    string,
    Record<string, MavlinkAutopilotVersion>
  >;
  mavlinkParamsBySession: Record<string, Record<string, MavlinkParameterValue>>;
  mavlinkProtocolStatsBySession: Record<string, MavlinkProtocolStats>;
  channelDescriptorsBySession: Record<string, ChannelDescriptor[]>;
  channelSamplesBySession: Record<string, Record<string, ChannelSample[]>>;
  channelSampleLimitBySession: Record<string, number>;
  rawFrameLimitBySession: Record<string, number>;
  logsBySession: Record<string, SessionLogEntry[]>;
  peersBySession: Record<string, SessionPeerInfo[]>;
  selectedPeerBySession: Record<string, string | null>;
  plotUiBySession: Record<string, PlotPanelUiState>;
  activePanelBySession: Record<string, SessionPanelTabId>;
  dynamicPanelsBySession: Record<string, MavlinkToolPanelTabId[]>;
  repeatSendBySession: Record<string, SessionRepeatSendEvent>;
  pendingMavlinkParamWritesBySession: Record<
    string,
    Record<string, PendingMavlinkParameterWrite>
  >;

  // Session start timestamps (for X-axis offset)
  sessionStartedAtMsById: Record<string, number>;

  // Last non-null status message per session (for file complete/partial, error details)
  sessionStatusMessageById: Record<string, string>;

  // Remote log state (MAVLink SD-log catalog + download)
  remoteLogCatalogBySession: Record<string, RemoteLogEntry[]>;
  remoteLogDownloadBySession: Record<string, RemoteLogDownloadProgress | null>;
  remoteLogDeleteBySession: Record<string, RemoteLogDeleteProgress | null>;

  // Errors are scoped to the resource that produced them. App-shell failures
  // are surfaced through the toast and diagnostics stores.
  workspaceErrorsBySession: Record<string, string>;

  // --- Actions ---

  setParserDescriptors: (descriptors: ParserDescriptor[]) => void;

  // Session CRUD (call only after backend confirmation)
  addSession: (config: SessionConfig) => void;
  replaceSession: (config: SessionConfig) => void;
  removeSessionDef: (sessionId: string) => void;
  setActiveSession: (sessionId: string | null) => void;
  setSessionStatusLocally: (sessionId: string, status: SessionStatus) => void;
  setSelectedPeer: (sessionId: string, peerId: string | null) => void;
  setSessionActivePanel: (sessionId: string, panel: SessionPanelTabId) => void;
  openSessionDynamicPanel: (sessionId: string, panel: MavlinkToolPanelTabId) => void;
  closeSessionDynamicPanel: (sessionId: string, panel: MavlinkToolPanelTabId) => void;
  trackMavlinkParameterWrite: (
    sessionId: string,
    key: string,
    write: PendingMavlinkParameterWrite,
  ) => void;
  clearPendingMavlinkParameterWrites: (sessionId: string) => void;

  // Error handling
  setSessionWorkspaceError: (sessionId: string, msg: string | null) => void;

  // Event appliers
  applySessionStatus: (event: SessionStatusEvent) => void;
  applySessionRepeatSend: (event: SessionRepeatSendEvent) => void;
  applyRawFrames: (events: RawFrameEvent[]) => void;
  applyDecodedMessages: (events: DecodedMessage[]) => void;
  applyMavlinkAutopilotVersions: (events: MavlinkAutopilotVersion[]) => void;
  applyMavlinkParams: (events: MavlinkParameterValue[]) => void;
  applyChannelDescriptors: (events: ChannelDescriptor[]) => void;
  applyChannelSamples: (events: ChannelSample[]) => void;
  applyLogs: (events: SessionLogEntry[]) => void;
  applySessionPeers: (sessionId: string, peers: SessionPeerInfo[]) => void;

  // Buffer management
  clearRawFrames: (sessionId: string, peerId?: string | null) => void;
  clearDecodedGroups: (sessionId: string, peerId?: string | null) => void;
  clearMavlinkParams: (sessionId: string, peerId?: string | null) => void;
  clearChannelSamples: (sessionId: string, peerId?: string | null) => void;
  setChannelSampleLimit: (sessionId: string, maxSamples: number) => void;
  setRawFrameLimit: (sessionId: string, maxFrames: number) => void;
  clearLogs: (sessionId: string, peerId?: string | null) => void;
  updatePlotUi: (
    sessionId: string,
    updater: PlotPanelUiState | PlotPanelUiUpdater,
  ) => void;

  // Remote log
  applyRemoteLogCatalog: (events: RemoteLogEntry[]) => void;
  applyRemoteLogDownloadProgress: (events: RemoteLogDownloadProgress[]) => void;
  applyRemoteLogDeleteProgress: (events: RemoteLogDeleteProgress[]) => void;
  clearRemoteLogState: (sessionId: string) => void;
}

// ---------------------------------------------------------------------------
// Selectors (exported as standalone functions for convenience)
// ---------------------------------------------------------------------------

export const selectActiveConfig = (s: SessionState): SessionConfig | null => {
  if (!s.activeSessionId) return null;
  return s.sessionsById[s.activeSessionId] ?? null;
};

export const selectActiveStatus = (s: SessionState): SessionStatus => {
  if (!s.activeSessionId) return 'idle';
  return s.sessionStatusById[s.activeSessionId] ?? 'idle';
};

export const selectActiveCapabilities = (s: SessionState): ParserCapabilities | null => {
  const config = selectActiveConfig(s);
  if (!config) return null;
  const parserId = config.parser.id;
  const desc = s.parserDescriptors.find((d) => d.id === parserId);
  return desc?.capabilities ?? null;
};

export const selectActiveRawFrames = (s: SessionState): RawFrameEvent[] => {
  if (!s.activeSessionId) return EMPTY_RAW_FRAMES;
  return s.rawFramesBySession[s.activeSessionId] ?? EMPTY_RAW_FRAMES;
};

export const selectActiveDecodedGroups = (
  s: SessionState,
): Record<string, DecodedMessageGroup> => {
  if (!s.activeSessionId) return EMPTY_DECODED_GROUPS;
  return s.decodedGroupsBySession[s.activeSessionId] ?? EMPTY_DECODED_GROUPS;
};

export const selectActiveChannelDescriptors = (s: SessionState): ChannelDescriptor[] => {
  if (!s.activeSessionId) return EMPTY_CHANNEL_DESCRIPTORS;
  return s.channelDescriptorsBySession[s.activeSessionId] ?? EMPTY_CHANNEL_DESCRIPTORS;
};

export const selectActiveChannelSamples = (
  s: SessionState,
): Record<string, ChannelSample[]> => {
  if (!s.activeSessionId) return EMPTY_CHANNEL_SAMPLES;
  return s.channelSamplesBySession[s.activeSessionId] ?? EMPTY_CHANNEL_SAMPLES;
};

export const selectActiveLogs = (s: SessionState): SessionLogEntry[] => {
  if (!s.activeSessionId) return EMPTY_LOGS;
  return s.logsBySession[s.activeSessionId] ?? EMPTY_LOGS;
};

export const selectActivePeers = (s: SessionState): SessionPeerInfo[] => {
  if (!s.activeSessionId) return EMPTY_SESSION_PEERS;
  return s.peersBySession[s.activeSessionId] ?? EMPTY_SESSION_PEERS;
};

export const selectActivePeerId = (s: SessionState): string | null => {
  if (!s.activeSessionId) return null;
  return s.selectedPeerBySession[s.activeSessionId] ?? null;
};

export const selectSessionStartedAtMs = (s: SessionState): number => {
  if (!s.activeSessionId) return 0;
  return s.sessionStartedAtMsById[s.activeSessionId] ?? 0;
};

export const selectActiveStatusMessage = (s: SessionState): string | null => {
  if (!s.activeSessionId) return null;
  return s.sessionStatusMessageById[s.activeSessionId] ?? null;
};

export const selectActiveRemoteLogCatalog = (s: SessionState): RemoteLogEntry[] => {
  if (!s.activeSessionId) return EMPTY_REMOTE_LOG_CATALOG;
  return s.remoteLogCatalogBySession[s.activeSessionId] ?? EMPTY_REMOTE_LOG_CATALOG;
};

export const selectActiveRemoteLogDownload = (
  s: SessionState,
): RemoteLogDownloadProgress | null => {
  if (!s.activeSessionId) return null;
  return s.remoteLogDownloadBySession[s.activeSessionId] ?? null;
};

export const selectActiveRawFrameLimit = (s: SessionState): number => {
  if (!s.activeSessionId) return DEFAULT_MAX_RAW_FRAMES;
  return s.rawFrameLimitBySession[s.activeSessionId] ?? DEFAULT_MAX_RAW_FRAMES;
};

export function matchesPeerFilter(
  itemPeerId: string | undefined,
  selectedPeerId: string | null | undefined,
): boolean {
  return !selectedPeerId || itemPeerId === selectedPeerId;
}

export function filterRawFramesByPeer(
  frames: RawFrameEvent[],
  selectedPeerId: string | null | undefined,
): RawFrameEvent[] {
  if (!selectedPeerId) return frames;
  return frames.filter((frame) => matchesPeerFilter(frame.peerId, selectedPeerId));
}

export function filterDecodedGroupsByPeer(
  groups: Record<string, DecodedMessageGroup>,
  selectedPeerId: string | null | undefined,
): Record<string, DecodedMessageGroup> {
  if (!selectedPeerId) return groups;
  return Object.fromEntries(
    Object.entries(groups).filter(([, group]) =>
      matchesPeerFilter(group.lastMessage.peerId, selectedPeerId),
    ),
  );
}

export function filterMavlinkParamsByPeer(
  params: Record<string, MavlinkParameterValue>,
  selectedPeerId: string | null | undefined,
): Record<string, MavlinkParameterValue> {
  if (!selectedPeerId) return params;
  return Object.fromEntries(
    Object.entries(params).filter(([, param]) =>
      matchesPeerFilter(param.peerId, selectedPeerId),
    ),
  );
}

export function filterChannelDescriptorsByPeer(
  descriptors: ChannelDescriptor[],
  selectedPeerId: string | null | undefined,
): ChannelDescriptor[] {
  if (!selectedPeerId) return descriptors;
  return descriptors.filter((descriptor) =>
    matchesPeerFilter(descriptor.peerId, selectedPeerId),
  );
}

export function filterChannelSamplesByPeer(
  sampleMap: Record<string, ChannelSample[]>,
  selectedPeerId: string | null | undefined,
): Record<string, ChannelSample[]> {
  if (!selectedPeerId) return sampleMap;

  const next: Record<string, ChannelSample[]> = {};
  for (const [channelKey, samples] of Object.entries(sampleMap)) {
    const filtered = samples.filter((sample) =>
      matchesPeerFilter(sample.peerId, selectedPeerId),
    );
    if (filtered.length > 0) next[channelKey] = filtered;
  }
  return next;
}

export function filterLogsByPeer(
  logs: SessionLogEntry[],
  selectedPeerId: string | null | undefined,
): SessionLogEntry[] {
  if (!selectedPeerId) return logs;
  return logs.filter((entry) => matchesPeerFilter(entry.peerId, selectedPeerId));
}

export function filterRemoteLogCatalogByPeer(
  entries: RemoteLogEntry[],
  selectedPeerId: string | null | undefined,
): RemoteLogEntry[] {
  if (!selectedPeerId) return entries;
  return entries.filter((entry) => matchesPeerFilter(entry.peerId, selectedPeerId));
}

export function filterRemoteLogDownloadByPeer(
  progress: RemoteLogDownloadProgress | null,
  selectedPeerId: string | null | undefined,
): RemoteLogDownloadProgress | null {
  if (!progress || !selectedPeerId) return progress;
  return matchesPeerFilter(progress.peerId, selectedPeerId) ? progress : null;
}

export function filterRemoteLogDeleteByPeer(
  progress: RemoteLogDeleteProgress | null,
  selectedPeerId: string | null | undefined,
): RemoteLogDeleteProgress | null {
  if (!progress || !selectedPeerId) return progress;
  return matchesPeerFilter(progress.peerId, selectedPeerId) ? progress : null;
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useSessionStore = create<SessionState>((set, get) => ({
  sessionsById: {},
  sessionOrder: [],
  activeSessionId: null,
  parserDescriptors: [],
  sessionStatusById: {},
  rawFramesBySession: {},
  decodedGroupsBySession: {},
  mavlinkAutopilotVersionsBySession: {},
  mavlinkParamsBySession: {},
  mavlinkProtocolStatsBySession: {},
  channelDescriptorsBySession: {},
  channelSamplesBySession: {},
  channelSampleLimitBySession: {},
  rawFrameLimitBySession: {},
  logsBySession: {},
  peersBySession: {},
  selectedPeerBySession: {},
  plotUiBySession: {},
  activePanelBySession: {},
  dynamicPanelsBySession: {},
  repeatSendBySession: {},
  pendingMavlinkParamWritesBySession: {},
  sessionStartedAtMsById: {},
  sessionStatusMessageById: {},
  remoteLogCatalogBySession: {},
  remoteLogDownloadBySession: {},
  remoteLogDeleteBySession: {},
  workspaceErrorsBySession: {},

  // --- Parser descriptors ---

  setParserDescriptors: (descriptors) => set({ parserDescriptors: descriptors }),

  // --- Session CRUD ---

  addSession: (config) =>
    set((s) => ({
      sessionsById: { ...s.sessionsById, [config.id]: config },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),

  replaceSession: (config) =>
    set((s) => ({
      sessionsById: { ...s.sessionsById, [config.id]: config },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),

  removeSessionDef: (sessionId) =>
    set((s) => {
      return {
        sessionsById: withoutKey(s.sessionsById, sessionId),
        sessionOrder: s.sessionOrder.filter((id) => id !== sessionId),
        activeSessionId: s.activeSessionId === sessionId ? null : s.activeSessionId,
        sessionStatusById: withoutKey(s.sessionStatusById, sessionId),
        sessionStartedAtMsById: withoutKey(s.sessionStartedAtMsById, sessionId),
        sessionStatusMessageById: withoutKey(s.sessionStatusMessageById, sessionId),
        remoteLogCatalogBySession: withoutKey(s.remoteLogCatalogBySession, sessionId),
        remoteLogDownloadBySession: withoutKey(s.remoteLogDownloadBySession, sessionId),
        remoteLogDeleteBySession: withoutKey(s.remoteLogDeleteBySession, sessionId),
        rawFramesBySession: withoutKey(s.rawFramesBySession, sessionId),
        decodedGroupsBySession: withoutKey(s.decodedGroupsBySession, sessionId),
        mavlinkAutopilotVersionsBySession: withoutKey(
          s.mavlinkAutopilotVersionsBySession,
          sessionId,
        ),
        mavlinkParamsBySession: withoutKey(s.mavlinkParamsBySession, sessionId),
        mavlinkProtocolStatsBySession: withoutKey(s.mavlinkProtocolStatsBySession, sessionId),
        channelDescriptorsBySession: withoutKey(s.channelDescriptorsBySession, sessionId),
        channelSamplesBySession: withoutKey(s.channelSamplesBySession, sessionId),
        channelSampleLimitBySession: withoutKey(s.channelSampleLimitBySession, sessionId),
        rawFrameLimitBySession: withoutKey(s.rawFrameLimitBySession, sessionId),
        logsBySession: withoutKey(s.logsBySession, sessionId),
        peersBySession: withoutKey(s.peersBySession, sessionId),
        selectedPeerBySession: withoutKey(s.selectedPeerBySession, sessionId),
        plotUiBySession: withoutKey(s.plotUiBySession, sessionId),
        activePanelBySession: withoutKey(s.activePanelBySession, sessionId),
        dynamicPanelsBySession: withoutKey(s.dynamicPanelsBySession, sessionId),
        repeatSendBySession: withoutKey(s.repeatSendBySession, sessionId),
        pendingMavlinkParamWritesBySession: withoutKey(
          s.pendingMavlinkParamWritesBySession,
          sessionId,
        ),
        workspaceErrorsBySession: withoutKey(s.workspaceErrorsBySession, sessionId),
      };
    }),

  setActiveSession: (sessionId) => set({ activeSessionId: sessionId }),

  setSessionStatusLocally: (sessionId, status) =>
    set((s) => ({
      sessionStatusById: { ...s.sessionStatusById, [sessionId]: status },
    })),

  setSelectedPeer: (sessionId, peerId) =>
    set((s) => ({
      selectedPeerBySession: {
        ...s.selectedPeerBySession,
        [sessionId]: peerId,
      },
    })),

  setSessionActivePanel: (sessionId, panel) =>
    set((s) => ({
      activePanelBySession: { ...s.activePanelBySession, [sessionId]: panel },
    })),

  openSessionDynamicPanel: (sessionId, panel) =>
    set((s) => {
      const current = s.dynamicPanelsBySession[sessionId] ?? [];
      return {
        dynamicPanelsBySession: current.includes(panel)
          ? s.dynamicPanelsBySession
          : {
              ...s.dynamicPanelsBySession,
              [sessionId]: [...current, panel],
            },
        activePanelBySession: { ...s.activePanelBySession, [sessionId]: panel },
      };
    }),

  closeSessionDynamicPanel: (sessionId, panel) =>
    set((s) => ({
      dynamicPanelsBySession: {
        ...s.dynamicPanelsBySession,
        [sessionId]: (s.dynamicPanelsBySession[sessionId] ?? []).filter(
          (item) => item !== panel,
        ),
      },
    })),

  trackMavlinkParameterWrite: (sessionId, key, write) => {
    const latestParam = get().mavlinkParamsBySession[sessionId]?.[key];
    if (latestParam && latestParam.timestampMs > write.baselineTimestampMs) {
      if (!mavlinkParamValuesClose(latestParam.value, write.value)) {
        get().setSessionWorkspaceError(
          sessionId,
          `Parameter write was not accepted: ${write.name}: ${formatMavlinkParamValue(latestParam.value)}`,
        );
      }
      return;
    }

    set((s) => ({
      pendingMavlinkParamWritesBySession: {
        ...s.pendingMavlinkParamWritesBySession,
        [sessionId]: {
          ...(s.pendingMavlinkParamWritesBySession[sessionId] ?? {}),
          [key]: write,
        },
      },
    }));

    globalThis.setTimeout(() => {
      const current = get().pendingMavlinkParamWritesBySession[sessionId]?.[key];
      if (current?.requestId !== write.requestId) return;

      set((s) => {
        const sessionWrites = { ...(s.pendingMavlinkParamWritesBySession[sessionId] ?? {}) };
        delete sessionWrites[key];
        return {
          pendingMavlinkParamWritesBySession: Object.keys(sessionWrites).length > 0
            ? { ...s.pendingMavlinkParamWritesBySession, [sessionId]: sessionWrites }
            : withoutKey(s.pendingMavlinkParamWritesBySession, sessionId),
        };
      });
      get().setSessionWorkspaceError(sessionId, `Parameter write timed out: ${write.name}`);
    }, 5000);
  },

  clearPendingMavlinkParameterWrites: (sessionId) =>
    set((s) => ({
      pendingMavlinkParamWritesBySession: withoutKey(
        s.pendingMavlinkParamWritesBySession,
        sessionId,
      ),
    })),

  setSessionWorkspaceError: (sessionId, msg) => {
    if (msg) {
      appendAppLog({
        level: 'error',
        scope: `session:${sessionId}`,
        message: msg,
      });
    }
    set((s) => ({
      workspaceErrorsBySession: msg
        ? { ...s.workspaceErrorsBySession, [sessionId]: msg }
        : withoutKey(s.workspaceErrorsBySession, sessionId),
    }));
  },

  // --- Event appliers ---

  applySessionStatus: (event) =>
    set((s) => {
      const sid = event.sessionId;
      const isFileSession = s.sessionsById[sid]?.transport.kind === 'file';
      const isTerminalSession = s.sessionsById[sid]?.parser.id === 'terminal';
      const isFileReload = isFileSession && event.status === 'loading';
      const isNewLiveConnect = event.status === 'connecting';

      // Clear remote-log state on fresh live connection cycle.
      const nextRemoteLogCatalog = isNewLiveConnect
        ? { ...s.remoteLogCatalogBySession, [sid]: [] as RemoteLogEntry[] }
        : s.remoteLogCatalogBySession;
      const nextRemoteLogDownload = isNewLiveConnect
        ? { ...s.remoteLogDownloadBySession, [sid]: null as RemoteLogDownloadProgress | null }
        : s.remoteLogDownloadBySession;
      const nextRemoteLogDelete = isNewLiveConnect
        ? { ...s.remoteLogDeleteBySession, [sid]: null as RemoteLogDeleteProgress | null }
        : s.remoteLogDeleteBySession;

      const clearSamples =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.channelSamplesBySession, [sid]: {} }
          : s.channelSamplesBySession;

      const clearRawFrames = isFileReload || (isTerminalSession && isNewLiveConnect)
        ? { ...s.rawFramesBySession, [sid]: [] }
        : s.rawFramesBySession;

      const clearDecodedGroups = isFileReload
        ? { ...s.decodedGroupsBySession, [sid]: {} }
        : s.decodedGroupsBySession;

      const clearMavlinkStats =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.mavlinkProtocolStatsBySession, [sid]: EMPTY_MAVLINK_PROTOCOL_STATS }
          : s.mavlinkProtocolStatsBySession;

      const clearMavlinkParams =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.mavlinkParamsBySession, [sid]: {} }
          : s.mavlinkParamsBySession;
      const clearMavlinkAutopilotVersions =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.mavlinkAutopilotVersionsBySession, [sid]: {} }
          : s.mavlinkAutopilotVersionsBySession;
      const clearPendingMavlinkWrites =
        event.status === 'connecting' || event.status === 'loading' || event.status === 'idle'
          ? withoutKey(s.pendingMavlinkParamWritesBySession, sid)
          : s.pendingMavlinkParamWritesBySession;
      const nextRepeatSendState =
        event.status === 'idle' || event.status === 'error'
          ? withoutKey(s.repeatSendBySession, sid)
          : s.repeatSendBySession;

      const clearChannelDescriptors = isFileReload
        ? { ...s.channelDescriptorsBySession, [sid]: [] }
        : s.channelDescriptorsBySession;

      const clearLogs = isFileReload
        ? { ...s.logsBySession, [sid]: [] }
        : s.logsBySession;

      const clearPeers =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.peersBySession, [sid]: [] }
          : s.peersBySession;

      const clearSelectedPeer =
        event.status === 'connecting' || event.status === 'loading'
          ? { ...s.selectedPeerBySession, [sid]: null }
          : s.selectedPeerBySession;

      const nextMessage =
        event.message != null
          ? { ...s.sessionStatusMessageById, [sid]: event.message }
          : isFileReload
            ? Object.fromEntries(
                Object.entries(s.sessionStatusMessageById).filter(([id]) => id !== sid),
              )
            : s.sessionStatusMessageById;

      const shouldPauseReadOnlyPlots = isFileSession && event.status === 'ready';
      const currentPlotUi = s.plotUiBySession[sid];
      const pausedPlotUi = currentPlotUi && shouldPauseReadOnlyPlots
        ? pausePlotUiCharts(currentPlotUi)
        : currentPlotUi;
      const nextPlotUiBySession =
        pausedPlotUi && pausedPlotUi !== currentPlotUi
          ? { ...s.plotUiBySession, [sid]: pausedPlotUi }
          : s.plotUiBySession;

      if (event.status === 'error' && event.message) {
        appendAppLog({
          level: 'error',
          scope: `session:${sid}`,
          message: event.message,
        });
      }

      const nextWorkspaceErrors =
        event.status === 'error' && event.message
          ? { ...s.workspaceErrorsBySession, [sid]: event.message }
          : event.status === 'connected' || event.status === 'ready' || event.status === 'idle'
            ? withoutKey(s.workspaceErrorsBySession, sid)
            : s.workspaceErrorsBySession;

      return {
        sessionStatusById: { ...s.sessionStatusById, [sid]: event.status },
        sessionStartedAtMsById:
          event.status === 'connected'
            ? { ...s.sessionStartedAtMsById, [sid]: Date.now() }
            : isFileReload
              ? { ...s.sessionStartedAtMsById, [sid]: 0 }
            : s.sessionStartedAtMsById,
        sessionStatusMessageById: nextMessage,
        rawFramesBySession: clearRawFrames,
        decodedGroupsBySession: clearDecodedGroups,
        mavlinkAutopilotVersionsBySession: clearMavlinkAutopilotVersions,
        mavlinkParamsBySession: clearMavlinkParams,
        pendingMavlinkParamWritesBySession: clearPendingMavlinkWrites,
        repeatSendBySession: nextRepeatSendState,
        mavlinkProtocolStatsBySession: clearMavlinkStats,
        channelDescriptorsBySession: clearChannelDescriptors,
        channelSamplesBySession: clearSamples,
        logsBySession: clearLogs,
        peersBySession: clearPeers,
        selectedPeerBySession: clearSelectedPeer,
        plotUiBySession: nextPlotUiBySession,
        remoteLogCatalogBySession: nextRemoteLogCatalog,
        remoteLogDownloadBySession: nextRemoteLogDownload,
        remoteLogDeleteBySession: nextRemoteLogDelete,
        workspaceErrorsBySession: nextWorkspaceErrors,
      };
    }),

  applySessionRepeatSend: (event) =>
    set((s) => {
      const current = s.repeatSendBySession[event.sessionId];
      const isActive = event.status === 'started' || event.status === 'progress';

      if (isActive) {
        if (
          event.status === 'progress'
          && current
          && current.runId !== event.runId
        ) {
          return {};
        }
        return {
          repeatSendBySession: {
            ...s.repeatSendBySession,
            [event.sessionId]: event,
          },
        };
      }

      if (current && current.runId !== event.runId) return {};

      return {
        repeatSendBySession: withoutKey(s.repeatSendBySession, event.sessionId),
        workspaceErrorsBySession: event.status === 'error'
          ? {
              ...s.workspaceErrorsBySession,
              [event.sessionId]: event.message ?? 'Repeat send failed',
            }
          : s.workspaceErrorsBySession,
      };
    }),

  applyRawFrames: (events) =>
    set((s) => {
      const bySession: Record<string, RawFrameEvent[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.rawFramesBySession };
      for (const [sid, frames] of Object.entries(bySession)) {
        const limit = s.rawFrameLimitBySession[sid] ?? DEFAULT_MAX_RAW_FRAMES;
        const cur = next[sid] ?? [];
        next[sid] = appendBounded(cur, frames, limit);
      }
      return { rawFramesBySession: next };
    }),

  applyDecodedMessages: (events) =>
    set((s) => {
      const bySession: Record<string, DecodedMessage[]> = {};
      for (const msg of events) {
        (bySession[msg.sessionId] ??= []).push(msg);
      }

      const next = { ...s.decodedGroupsBySession };
      let nextMavlinkStats = s.mavlinkProtocolStatsBySession;
      let mavlinkStatsChanged = false;
      for (const [sid, messages] of Object.entries(bySession)) {
        const groups = { ...(next[sid] ?? {}) };
        const groupedMessages: Record<
          string,
          { countDelta: number; lastMessage: DecodedMessage; timestamps: number[] }
        > = {};

        for (const msg of messages) {
          const group = groupedMessages[msg.messageKey] ?? {
            countDelta: 0,
            lastMessage: msg,
            timestamps: [],
          };
          group.countDelta += decodedMessageCountDelta(msg);
          group.lastMessage = msg;
          group.timestamps.push(msg.timestampMs);
          groupedMessages[msg.messageKey] = group;
        }

        for (const [messageKey, update] of Object.entries(groupedMessages)) {
          const existing = groups[messageKey];
          const now = update.lastMessage.timestampMs;
          const cutoff = now - RATE_WINDOW_MS;
          const recentTimestamps = appendRecentTimestamps(
            existing?.recentTimestamps ?? [],
            update.timestamps,
            cutoff,
          );

          groups[messageKey] = {
            messageKey,
            messageName: update.lastMessage.messageName,
            count: (existing?.count ?? 0) + update.countDelta,
            lastMessage: update.lastMessage,
            lastSeenMs: now,
            recentTimestamps,
          };
        }

        const keys = Object.keys(groups);
        if (keys.length > MAX_DECODED_GROUPS) {
          const sorted = [...keys].sort(
            (a, b) => (groups[a].lastSeenMs ?? 0) - (groups[b].lastSeenMs ?? 0),
          );
          for (const k of sorted.slice(0, keys.length - MAX_DECODED_GROUPS)) {
            delete groups[k];
          }
        }

        next[sid] = groups;

        const currentStats = nextMavlinkStats[sid] ?? EMPTY_MAVLINK_PROTOCOL_STATS;
        const updatedStats = updateMavlinkProtocolStatsBatch(currentStats, messages);
        if (updatedStats !== currentStats) {
          if (!mavlinkStatsChanged) {
            nextMavlinkStats = { ...nextMavlinkStats };
            mavlinkStatsChanged = true;
          }
          nextMavlinkStats[sid] = updatedStats;
        }
      }
      return {
        decodedGroupsBySession: next,
        ...(mavlinkStatsChanged
          ? { mavlinkProtocolStatsBySession: nextMavlinkStats }
          : {}),
      };
    }),

  applyMavlinkAutopilotVersions: (events) =>
    set((s) => {
      const next = { ...s.mavlinkAutopilotVersionsBySession };
      for (const version of events) {
        const sid = version.sessionId;
        const current = { ...(next[sid] ?? {}) };
        current[mavlinkAutopilotVersionKey(version)] = version;
        next[sid] = current;
      }
      return { mavlinkAutopilotVersionsBySession: next };
    }),

  applyMavlinkParams: (events) => {
    const rejectedBySession = new Map<string, string[]>();
    set((s) => {
      const next = { ...s.mavlinkParamsBySession };
      let nextPendingWrites = s.pendingMavlinkParamWritesBySession;
      let pendingWritesChanged = false;

      for (const param of events) {
        const sid = param.sessionId;
        const key = mavlinkParamKey(param);
        const current = { ...(next[sid] ?? {}) };
        current[key] = param;
        next[sid] = current;

        const pending = nextPendingWrites[sid]?.[key];
        if (!pending || param.timestampMs <= pending.baselineTimestampMs) continue;

        if (!pendingWritesChanged) {
          nextPendingWrites = { ...nextPendingWrites };
          pendingWritesChanged = true;
        }
        const sessionWrites = { ...(nextPendingWrites[sid] ?? {}) };
        delete sessionWrites[key];
        if (Object.keys(sessionWrites).length > 0) {
          nextPendingWrites[sid] = sessionWrites;
        } else {
          delete nextPendingWrites[sid];
        }

        if (!mavlinkParamValuesClose(param.value, pending.value)) {
          const rejected = rejectedBySession.get(sid) ?? [];
          rejected.push(`${pending.name}: ${formatMavlinkParamValue(param.value)}`);
          rejectedBySession.set(sid, rejected);
        }
      }
      return {
        mavlinkParamsBySession: next,
        ...(pendingWritesChanged
          ? { pendingMavlinkParamWritesBySession: nextPendingWrites }
          : {}),
      };
    });

    for (const [sessionId, rejected] of rejectedBySession) {
      get().setSessionWorkspaceError(
        sessionId,
        `Parameter write was not accepted: ${rejected.join(', ')}`,
      );
    }
  },

  applyChannelDescriptors: (events) =>
    set((s) => {
      const bySession: Record<string, ChannelDescriptor[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.channelDescriptorsBySession };
      for (const [sid, descs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        const existing = new Set(cur.map((d) => d.channelKey));
        const added: ChannelDescriptor[] = [];
        for (const desc of descs) {
          if (existing.has(desc.channelKey)) continue;
          existing.add(desc.channelKey);
          added.push(desc);
        }
        next[sid] = [...cur, ...added];
      }
      return { channelDescriptorsBySession: next };
    }),

  applyChannelSamples: (events) =>
    set((s) => {
      const bySession: Record<string, Record<string, ChannelSample[]>> = {};
      for (const e of events) {
        const chMap = (bySession[e.sessionId] ??= {});
        (chMap[e.channelKey] ??= []).push(e);
      }
      const next = { ...s.channelSamplesBySession };
      for (const [sid, chMap] of Object.entries(bySession)) {
        const cur = { ...(next[sid] ?? {}) };
        const maxSamples =
          s.channelSampleLimitBySession[sid] ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL;
        for (const [chKey, samples] of Object.entries(chMap)) {
          cur[chKey] = appendBounded(
            cur[chKey] ?? [],
            samples,
            maxSamples,
          );
        }
        next[sid] = cur;
      }
      return { channelSamplesBySession: next };
    }),

  applyLogs: (events) =>
    set((s) => {
      const bySession: Record<string, SessionLogEntry[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.logsBySession };
      for (const [sid, logs] of Object.entries(bySession)) {
        const cur = next[sid] ?? [];
        next[sid] = [...cur, ...logs].slice(-MAX_LOGS);
      }
      return { logsBySession: next };
    }),

  applySessionPeers: (sessionId, peers) =>
    set((s) => {
      const selectedPeerId = s.selectedPeerBySession[sessionId] ?? null;
      const keepSelection =
        !selectedPeerId || peers.some((peer) => peer.peerId === selectedPeerId);
      return {
        peersBySession: { ...s.peersBySession, [sessionId]: peers },
        selectedPeerBySession: keepSelection
          ? s.selectedPeerBySession
          : { ...s.selectedPeerBySession, [sessionId]: null },
      };
    }),

  // --- Buffer management ---

  clearRawFrames: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.rawFramesBySession[sessionId] ?? [];
      const nextFrames = peerId
        ? current.filter((frame) => !matchesPeerFilter(frame.peerId, peerId))
        : [];
      return {
        rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: nextFrames },
      };
    }),

  clearDecodedGroups: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.decodedGroupsBySession[sessionId] ?? {};
      const nextGroups = peerId
        ? Object.fromEntries(
            Object.entries(current).filter(([, group]) =>
              !matchesPeerFilter(group.lastMessage.peerId, peerId),
            ),
          )
        : {};
      const nextStats = clearMavlinkProtocolStats(
        s.mavlinkProtocolStatsBySession[sessionId],
        peerId,
      );
      return {
        decodedGroupsBySession: { ...s.decodedGroupsBySession, [sessionId]: nextGroups },
        mavlinkProtocolStatsBySession: {
          ...s.mavlinkProtocolStatsBySession,
          [sessionId]: nextStats,
        },
      };
    }),

  clearMavlinkParams: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.mavlinkParamsBySession[sessionId] ?? {};
      const nextParams = peerId
        ? Object.fromEntries(
            Object.entries(current).filter(([, param]) =>
              !matchesPeerFilter(param.peerId, peerId),
            ),
          )
        : {};
      return {
        mavlinkParamsBySession: { ...s.mavlinkParamsBySession, [sessionId]: nextParams },
      };
    }),

  clearChannelSamples: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.channelSamplesBySession[sessionId] ?? {};
      if (!peerId) {
        return {
          channelSamplesBySession: { ...s.channelSamplesBySession, [sessionId]: {} },
        };
      }

      const nextSamples: Record<string, ChannelSample[]> = {};
      for (const [channelKey, samples] of Object.entries(current)) {
        const retained = samples.filter((sample) =>
          !matchesPeerFilter(sample.peerId, peerId),
        );
        if (retained.length > 0) nextSamples[channelKey] = retained;
      }

      return {
        channelSamplesBySession: {
          ...s.channelSamplesBySession,
          [sessionId]: nextSamples,
        },
      };
    }),

  setChannelSampleLimit: (sessionId, maxSamples) =>
    set((s) => {
      const normalizedLimit = normalizeChannelSampleLimit(maxSamples);
      const currentLimit =
        s.channelSampleLimitBySession[sessionId] ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL;
      if (normalizedLimit === currentLimit) return {};

      const currentSamples = s.channelSamplesBySession[sessionId] ?? {};
      const nextSamples = normalizedLimit < currentLimit
        ? Object.fromEntries(
            Object.entries(currentSamples).map(([channelKey, samples]) => [
              channelKey,
              samples.length > normalizedLimit ? samples.slice(-normalizedLimit) : samples,
            ]),
          )
        : currentSamples;

      return {
        channelSampleLimitBySession: {
          ...s.channelSampleLimitBySession,
          [sessionId]: normalizedLimit,
        },
        channelSamplesBySession:
          nextSamples === currentSamples
            ? s.channelSamplesBySession
            : { ...s.channelSamplesBySession, [sessionId]: nextSamples },
      };
    }),

  setRawFrameLimit: (sessionId, maxFrames) =>
    set((s) => {
      const limit = Math.min(
        MAX_RAW_FRAMES,
        Math.max(MIN_RAW_FRAMES, Math.trunc(maxFrames)),
      );
      const currentLimit = s.rawFrameLimitBySession[sessionId] ?? DEFAULT_MAX_RAW_FRAMES;
      if (limit === currentLimit) return {};

      const currentFrames = s.rawFramesBySession[sessionId] ?? [];
      const nextFrames = limit < currentLimit
        ? currentFrames.slice(-limit)
        : currentFrames;

      return {
        rawFrameLimitBySession: {
          ...s.rawFrameLimitBySession,
          [sessionId]: limit,
        },
        rawFramesBySession:
          nextFrames === currentFrames
            ? s.rawFramesBySession
            : { ...s.rawFramesBySession, [sessionId]: nextFrames },
      };
    }),

  clearLogs: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.logsBySession[sessionId] ?? [];
      const nextLogs = peerId
        ? current.filter((entry) => !matchesPeerFilter(entry.peerId, peerId))
        : [];
      return {
        logsBySession: { ...s.logsBySession, [sessionId]: nextLogs },
      };
    }),

  updatePlotUi: (sessionId, updater) =>
    set((s) => {
      const current = s.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE;
      const next =
        typeof updater === 'function' ? updater(current) : updater;
      if (next === current) return {};
      return {
        plotUiBySession: { ...s.plotUiBySession, [sessionId]: next },
      };
    }),

  // --- Remote log ---

  applyRemoteLogCatalog: (events) =>
    set((s) => {
      const bySession: Record<string, RemoteLogEntry[]> = {};
      for (const e of events) {
        (bySession[e.sessionId] ??= []).push(e);
      }
      const next = { ...s.remoteLogCatalogBySession };
      for (const [sid, entries] of Object.entries(bySession)) {
        const existing = next[sid] ?? [];
        next[sid] = entries.map((entry) => {
          const previous = existing.find(
            (item) =>
              item.logId === entry.logId
              && item.peerId === entry.peerId
              && item.localPath,
          );
          return previous?.localPath
            ? { ...entry, localPath: previous.localPath }
            : entry;
        });
      }
      return { remoteLogCatalogBySession: next };
    }),

  applyRemoteLogDownloadProgress: (events) =>
    set((s) => {
      const next = { ...s.remoteLogDownloadBySession };
      let nextCatalog = s.remoteLogCatalogBySession;
      for (const e of events) {
        next[e.sessionId] = e; // latest progress replaces previous
        if (
          e.localPath
          && (e.state === 'complete' || e.state === 'partial' || e.state === 'cancelled')
        ) {
          const catalog = nextCatalog[e.sessionId] ?? [];
          const updatedCatalog = catalog.map((entry) =>
            entry.logId === e.logId && entry.peerId === e.peerId
              ? { ...entry, localPath: e.localPath }
              : entry,
          );
          if (updatedCatalog.some((entry, index) => entry !== catalog[index])) {
            if (nextCatalog === s.remoteLogCatalogBySession) {
              nextCatalog = { ...s.remoteLogCatalogBySession };
            }
            nextCatalog[e.sessionId] = updatedCatalog;
          }
        }
      }
      return {
        remoteLogCatalogBySession: nextCatalog,
        remoteLogDownloadBySession: next,
      };
    }),

  applyRemoteLogDeleteProgress: (events) =>
    set((s) => {
      const nextDelete = { ...s.remoteLogDeleteBySession };
      let nextCatalog = s.remoteLogCatalogBySession;
      for (const event of events) {
        nextDelete[event.sessionId] = event;
        const isTerminal =
          event.state === 'complete' || event.state === 'partial' || event.state === 'error';
        if (isTerminal && event.deletedLogIds.length > 0) {
          const deleted = new Set(event.deletedLogIds);
          const catalog = nextCatalog[event.sessionId] ?? [];
          const filtered = catalog.filter(
            (entry) => !(entry.peerId === event.peerId && deleted.has(entry.logId)),
          );
          if (filtered.length !== catalog.length) {
            if (nextCatalog === s.remoteLogCatalogBySession) {
              nextCatalog = { ...s.remoteLogCatalogBySession };
            }
            nextCatalog[event.sessionId] = filtered;
          }
        }
      }
      return {
        remoteLogCatalogBySession: nextCatalog,
        remoteLogDeleteBySession: nextDelete,
      };
    }),

  clearRemoteLogState: (sessionId) =>
    set((s) => ({
      remoteLogCatalogBySession: { ...s.remoteLogCatalogBySession, [sessionId]: [] },
      remoteLogDownloadBySession: { ...s.remoteLogDownloadBySession, [sessionId]: null },
      remoteLogDeleteBySession: { ...s.remoteLogDeleteBySession, [sessionId]: null },
    })),
}));
