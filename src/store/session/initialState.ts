import type { SessionState } from './types';

export const sessionScopedDefaults = {
  cacheUsageBySession: {},
  cacheErrorsBySession: {},
  sessionsById: {},
  sessionStatusById: {},
  sessionGenerationById: {},
  rawFramesBySession: {},
  decodedGroupsBySession: {},
  mavlinkAutopilotVersionsBySession: {},
  mavlinkParamsBySession: {},
  mavlinkShellOutputBySession: {},
  mavlinkProtocolStatsBySession: {},
  channelDescriptorsBySession: {},
  channelSamplesBySession: {},
  logsBySession: {},
  peersBySession: {},
  selectedPeerBySession: {},
  plotUiBySession: {},
  plotRevealBySession: {},
  activePanelBySession: {},
  messageInspectorBySession: {},
  dynamicPanelsBySession: {},
  repeatSendBySession: {},
  pendingMavlinkParamWritesBySession: {},
  sessionStartedAtMsById: {},
  sessionStatusMessageById: {},
  remoteLogCatalogBySession: {},
  remoteLogDownloadsBySession: {},
  remoteLogDeletesBySession: {},
  workspaceErrorsBySession: {}
} satisfies Partial<SessionState>;

export const initialSessionState = {
  cacheBudgetBytes: null,
  resourceStats: null,
  memoryMonitorError: null,
  cacheEstimatedBytes: 0,
  ...sessionScopedDefaults,
  sessionOrder: [],
  activeSessionId: null,
  parserDescriptors: [],
} satisfies Partial<SessionState>;
