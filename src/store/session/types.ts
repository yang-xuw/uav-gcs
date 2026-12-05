import type { RecordBuffer } from '../../data/RecordBuffer';
import type { RawFrameBuffer } from '../../data/RawFrameBuffer';
import type { HammerDeviceCapabilities } from '../../models/mavlink/vehicle';
import type { MessageIntervalStatus } from '../../models/mavlink/messageInterval';
import type { ChannelSampleBuffer } from '../../data/ChannelSampleBuffer';
import type { ParameterActivity, ParameterBatchProgress, ParameterDefinitions, ParameterValue } from '../../models/parameters';
import type { ActuatorDraft, ActuatorValues, VehicleConfigurationState } from '../../models/mavlink/hammer/actuators';
import type { RadioConfigurationState, RadioDraft, RadioSnapshot } from '../../models/mavlink/hammer/radio';
import type { TuningConfigurationState, TuningDraft, TuningSnapshot } from '../../models/mavlink/hammer/tuning';
import type { TuningResponses, TuningTelemetry } from '../../models/mavlink/hammer/tuningTelemetry';
import type { ParameterValues } from '../../models/mavlink/hammer/parameterConfiguration';
import type { PlotPanelUiState, PlotPanelUiUpdater } from '../../models/plot';
import type { SessionDeliveryStats } from '../../models/resources';
import type { LogParameterSnapshot, LogParameterSnapshotChunk } from '../../models/logParameters';
import type {
  ChannelDescriptor,
  ChannelSampleBatch,
  DecodedMessage,
  MavlinkAutopilotVersion,
  MavlinkParameterValue,
  MavlinkShellOutput,
  ParserDescriptor,
  RawFrameEvent,
  RemoteLogCatalogSnapshot,
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  RemoteLogEntry,
  SessionConfig,
  SessionLogEntry,
  SessionPeerInfo,
  SessionRepeatSendEvent,
  SessionStatus,
  SessionStatusEvent,
} from '../../models/session';
import type { MavlinkToolPanelTabId, SessionPanelTabId } from '../../models/sessionWorkspace';
import type { CacheUsage } from './cacheBudget';
import { type MavlinkProtocolStats } from './mavlinkStats';

export interface DecodedMessageGroup {
  messageKey: string;
  messageName: string;
  count: number;
  lastMessage: DecodedMessage;
  lastSeenMs: number;
  recentTimestamps: number[];
}

export interface PendingMavlinkParameterWrite {
  requestId: string;
  name: string;
  value: ParameterValue;
  protocol?: 'standard' | 'hammer';
  baselineTimestampMs: number;
}

export interface MessageInspectorView {
  selectedKey?: string;
  timestampUs?: number;
  recordIndex?: number;
  recordMessageKey?: string;
}

export interface SessionState {
  cacheBudgetBytes: number | null;
  resourceStats: SessionDeliveryStats | null;
  memoryMonitorError: string | null;
  cacheEstimatedBytes: number;
  cacheUsageBySession: Record<string, CacheUsage>;
  cacheErrorsBySession: Record<string, string>;
  // Session definitions
  sessionsById: Record<string, SessionConfig>;
  sessionOrder: string[];
  activeSessionId: string | null;

  // Parser registry
  parserDescriptors: ParserDescriptor[];

  // Runtime state
  sessionStatusById: Record<string, SessionStatus>;
  sessionGenerationById: Record<string, number>;

  // Data buffers
  messageHistoryBySession: Record<string, RecordBuffer<DecodedMessage>>;
  rawFramesBySession: Record<string, RawFrameBuffer>;
  decodedGroupsBySession: Record<string, Record<string, DecodedMessageGroup>>;
  mavlinkAutopilotVersionsBySession: Record<
    string,
    Record<string, MavlinkAutopilotVersion>
  >;
  mavlinkParamsBySession: Record<string, Record<string, MavlinkParameterValue>>;
  logParameterSnapshotsBySession: Record<string, LogParameterSnapshot[]>;
  pendingLogParameterSnapshotBySession: Record<string, LogParameterSnapshotChunk>;
  selectedLogParameterSnapshotBySession: Record<string, string>;
  applyLogParameterSnapshot: (chunk: LogParameterSnapshotChunk) => void;
  selectLogParameterSnapshot: (sessionId: string, snapshotId: string) => void;
  hammerDevicesBySession: Record<string, Record<string, HammerDeviceCapabilities>>;
  messageIntervalsBySession: Record<string, Record<string, MessageIntervalStatus>>;
  beginMessageIntervalRequest: (event: MessageIntervalStatus & { state: 'pending' }) => void;
  applyMessageIntervals: (events: MessageIntervalStatus[]) => void;
  parameterActivityBySession: Record<string, Record<string, ParameterActivity>>;
  parameterDefinitionsBySession: Record<string, Record<string, ParameterDefinitions>>;
  parameterBatchesBySession: Record<string, Record<string, ParameterBatchProgress>>;
  configurationBySession: Record<string, VehicleConfigurationState>;
  radioConfigurationBySession: Record<string, RadioConfigurationState>;
  tuningConfigurationBySession: Record<string, TuningConfigurationState>;
  tuningTelemetryBySession: Record<string, TuningTelemetry>;
  mavlinkShellOutputBySession: Record<string, MavlinkShellOutput[]>;
  mavlinkProtocolStatsBySession: Record<string, MavlinkProtocolStats>;
  channelDescriptorsBySession: Record<string, ChannelDescriptor[]>;
  channelSamplesBySession: Record<string, Record<string, ChannelSampleBuffer>>;
  logsBySession: Record<string, SessionLogEntry[]>;
  peersBySession: Record<string, SessionPeerInfo[]>;
  selectedPeerBySession: Record<string, string | null>;
  plotUiBySession: Record<string, PlotPanelUiState>;
  plotRevealBySession: Record<string, string | null>;
  activePanelBySession: Record<string, SessionPanelTabId>;
  messageInspectorBySession: Record<string, MessageInspectorView>;
  dynamicPanelsBySession: Record<string, MavlinkToolPanelTabId[]>;
  repeatSendBySession: Record<string, SessionRepeatSendEvent>;
  repeatSendResultBySession: Record<string, SessionRepeatSendEvent>;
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
  remoteLogDownloadsBySession: Record<string, Record<string, RemoteLogDownloadProgress>>;
  remoteLogDeletesBySession: Record<string, Record<string, RemoteLogDeleteProgress>>;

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
  updateMessageInspector: (sessionId: string, view: Partial<MessageInspectorView>) => void;
  revealPlotChart: (sessionId: string, chartId: string | null) => void;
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
  applyParameterActivity: (events: ParameterActivity[]) => void;
  applyParameterBatches: (events: ParameterBatchProgress[]) => void;
  applyParameterDefinitions: (events: ParameterDefinitions[]) => void;
  syncActuatorDraft: (sessionId: string, target: string, values: ActuatorValues, signature: string, generation: number) => void;
  editActuatorDraft: (sessionId: string, target: string, edits: ActuatorValues) => void;
  updateActuatorView: (sessionId: string, target: string, patch: Partial<Pick<ActuatorDraft, 'selected' | 'view' | 'preview' | 'needsRestart'>>) => void;
  resetActuatorDraft: (sessionId: string, target: string, values: ActuatorValues) => void;
  resolveActuatorConflict: (sessionId: string, target: string, id: number, deviceValue: ParameterValue, keepEdit: boolean) => void;
  syncRadioDraft: (sessionId: string, target: string, snapshot: RadioSnapshot, generation: number) => void;
  editRadioDraft: (sessionId: string, target: string, edits: ParameterValues) => void;
  updateRadioView: (sessionId: string, target: string, patch: Partial<Pick<RadioDraft, 'view' | 'modeEditor' | 'needsRestart'>>) => void;
  resetRadioDraft: (sessionId: string, target: string, snapshot: RadioSnapshot, generation: number) => void;
  resolveRadioConflict: (sessionId: string, target: string, id: number, deviceValue: ParameterValue, keepEdit: boolean) => void;
  syncTuningDraft: (sessionId: string, target: string, snapshot: TuningSnapshot, generation: number) => void;
  editTuningDraft: (sessionId: string, target: string, edits: ParameterValues) => void;
  updateTuningView: (sessionId: string, target: string, view: TuningDraft['view']) => void;
  updateTuningResponses: (sessionId: string, target: string, update: (current: TuningResponses) => TuningResponses) => void;
  resetTuningDraft: (sessionId: string, target: string, snapshot: TuningSnapshot, generation: number) => void;
  resolveTuningConflict: (sessionId: string, target: string, id: number, deviceValue: ParameterValue, keepEdit: boolean) => void;
  applyMavlinkShellOutput: (events: MavlinkShellOutput[]) => void;
  applyChannelDescriptors: (events: ChannelDescriptor[]) => void;
  applyChannelSamples: (batches: ChannelSampleBatch[]) => void;
  applyLogs: (events: SessionLogEntry[]) => void;
  applySessionPeers: (sessionId: string, peers: SessionPeerInfo[]) => void;

  // Buffer management
  clearRawFrames: (sessionId: string, peerId?: string | null, direction?: RawFrameEvent['direction']) => void;
  clearDecodedGroups: (sessionId: string, peerId?: string | null) => void;
  clearMavlinkParams: (sessionId: string, peerId?: string | null, target?: { systemId: number; componentId: number }) => void;
  clearChannelSamples: (sessionId: string, peerId?: string | null) => void;
  setRawFrameLimit: (sessionId: string, maxFrames: number | null) => void;
  clearLogs: (sessionId: string, peerId?: string | null) => void;
  updatePlotUi: (
    sessionId: string,
    updater: PlotPanelUiState | PlotPanelUiUpdater,
  ) => void;

  // Remote log
  applyRemoteLogCatalog: (snapshot: RemoteLogCatalogSnapshot) => void;
  applyRemoteLogDownloadProgress: (events: RemoteLogDownloadProgress[]) => void;
  applyRemoteLogDeleteProgress: (events: RemoteLogDeleteProgress[]) => void;
  clearRemoteLogState: (sessionId: string) => void;
}
