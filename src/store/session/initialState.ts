import { DEFAULT_CACHE_BUDGET_BYTES } from '../../models/bufferLimits';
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
  mavlinkProtocolStatsBySession: {},
  channelDescriptorsBySession: {},
  channelSamplesBySession: {},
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
  remoteLogDownloadsBySession: {},
  remoteLogDeletesBySession: {},
  workspaceErrorsBySession: {}
} satisfies Partial<SessionState>;

export const initialSessionState = {
  cacheBudgetBytes: DEFAULT_CACHE_BUDGET_BYTES,
  cacheEstimatedBytes: 0,
  ...sessionScopedDefaults,
  sessionOrder: [],
  activeSessionId: null,
  parserDescriptors: [],
} satisfies Partial<SessionState>;
