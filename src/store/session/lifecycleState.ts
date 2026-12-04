import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import type { SessionStatusEvent } from '../../models/session';
import type { ParameterActivity } from '../../models/parameters';
import { withoutKey } from './buffers';
import { EMPTY_MAVLINK_PROTOCOL_STATS } from './defaults';
import { sessionScopedDefaults } from './initialState';
import { pausePlotUiCharts } from './plotState';
import type { SessionState } from './types';
import { interruptParameterBatch } from './configurationSlice';
import { applyNamedConfigurationBatch } from '../../services/mavlink/hammer/parameters/configurationDraft';
import { interruptMessageIntervals } from './messageIntervalSlice';
import { interruptLogDownload, interruptLogDelete } from './remoteLogSlice';

export function interruptParameterActivity(activity: ParameterActivity): ParameterActivity {
  if (activity.state === 'writing') return { ...activity, state: 'unconfirmed', message: 'Connection closed before save confirmation. Read the value after reconnecting.' };
  if (activity.state === 'loading') return { ...activity, state: 'error', message: 'Parameter download interrupted by disconnection.' };
  return activity;
}

/** Enumerated from the same defaults used to create the store, so cleanup cannot omit a map. */
export function removeSessionData(state: SessionState, sessionId: string): Partial<SessionState> {
  return Object.fromEntries((Object.keys(sessionScopedDefaults) as (keyof typeof sessionScopedDefaults)[])
    .map(key => [key, withoutKey(state[key] as Record<string, unknown>, sessionId)]));
}

export function sessionStatusPatch(state: SessionState, event: SessionStatusEvent): Partial<SessionState> {
  const id = event.sessionId;
  const file = state.sessionsById[id].transport.kind === 'file';
  const starting = event.status === 'connecting' || event.status === 'loading';
  const stopped = event.status === 'idle' || event.status === 'error';
  const patch: Partial<SessionState> = {
    sessionStatusById: { ...state.sessionStatusById, [id]: event.status },
    sessionStatusMessageById: event.message != null
      ? { ...state.sessionStatusMessageById, [id]: event.message }
      : starting || event.status === 'connected' || event.status === 'idle'
        ? withoutKey(state.sessionStatusMessageById, id) : state.sessionStatusMessageById,
  };
  if (starting) Object.assign(patch, {
    plotRevealBySession: withoutKey(state.plotRevealBySession, id),
    messageInspectorBySession: withoutKey(state.messageInspectorBySession, id),
    cacheErrorsBySession: withoutKey(state.cacheErrorsBySession, id),
    channelSamplesBySession: { ...state.channelSamplesBySession, [id]: {} },
    tuningTelemetryBySession: withoutKey(state.tuningTelemetryBySession, id),
    messageHistoryBySession: withoutKey(state.messageHistoryBySession, id),
    decodedGroupsBySession: { ...state.decodedGroupsBySession, [id]: {} },
    channelDescriptorsBySession: { ...state.channelDescriptorsBySession, [id]: [] },
    mavlinkProtocolStatsBySession: { ...state.mavlinkProtocolStatsBySession, [id]: EMPTY_MAVLINK_PROTOCOL_STATS },
    mavlinkParamsBySession: { ...state.mavlinkParamsBySession, [id]: {} },
    logParameterSnapshotsBySession: withoutKey(state.logParameterSnapshotsBySession, id),
    pendingLogParameterSnapshotBySession: withoutKey(state.pendingLogParameterSnapshotBySession, id),
    selectedLogParameterSnapshotBySession: withoutKey(state.selectedLogParameterSnapshotBySession, id),
    hammerDevicesBySession: withoutKey(state.hammerDevicesBySession, id),
    messageIntervalsBySession: withoutKey(state.messageIntervalsBySession, id),
    parameterActivityBySession: { ...state.parameterActivityBySession, [id]: {} },
    parameterDefinitionsBySession: { ...state.parameterDefinitionsBySession, [id]: {} },
    mavlinkShellOutputBySession: { ...state.mavlinkShellOutputBySession, [id]: [] },
    mavlinkAutopilotVersionsBySession: { ...state.mavlinkAutopilotVersionsBySession, [id]: {} },
    peersBySession: { ...state.peersBySession, [id]: [] },
    selectedPeerBySession: { ...state.selectedPeerBySession, [id]: null },
    remoteLogCatalogBySession: { ...state.remoteLogCatalogBySession, [id]: [] },
    remoteLogDownloadsBySession: { ...state.remoteLogDownloadsBySession, [id]: {} },
    remoteLogDeletesBySession: { ...state.remoteLogDeletesBySession, [id]: {} },
    workspaceErrorsBySession: withoutKey(state.workspaceErrorsBySession, id),
  } satisfies Partial<SessionState>);
  if (starting || stopped) {
    patch.pendingLogParameterSnapshotBySession = withoutKey(state.pendingLogParameterSnapshotBySession, id);
    patch.pendingMavlinkParamWritesBySession = withoutKey(state.pendingMavlinkParamWritesBySession, id);
    patch.repeatSendBySession = withoutKey(state.repeatSendBySession, id);
    patch.repeatSendResultBySession = withoutKey(state.repeatSendResultBySession, id);
  }
  if (stopped && state.parameterActivityBySession[id]) {
    patch.parameterActivityBySession = { ...state.parameterActivityBySession, [id]: Object.fromEntries(
      Object.entries(state.parameterActivityBySession[id]).map(([key, activity]) => [key, interruptParameterActivity(activity)]),
    ) };
  }
  if (stopped && state.messageIntervalsBySession[id]) {
    patch.messageIntervalsBySession = { ...state.messageIntervalsBySession,
      [id]: interruptMessageIntervals(state.messageIntervalsBySession[id]) };
  }
  if (stopped) {
    patch.remoteLogDownloadsBySession = { ...state.remoteLogDownloadsBySession, [id]: Object.fromEntries(
      Object.entries(state.remoteLogDownloadsBySession[id] ?? {}).map(([key, progress]) => [key, interruptLogDownload(progress)]),
    ) };
    patch.remoteLogDeletesBySession = { ...state.remoteLogDeletesBySession, [id]: Object.fromEntries(
      Object.entries(state.remoteLogDeletesBySession[id] ?? {}).map(([key, progress]) => [key, interruptLogDelete(progress)]),
    ) };
  }
  if ((starting || stopped) && state.parameterBatchesBySession[id]) {
    patch.parameterBatchesBySession = { ...state.parameterBatchesBySession, [id]: Object.fromEntries(
      Object.entries(state.parameterBatchesBySession[id]).map(([key, batch]) => [key, interruptParameterBatch(batch)]),
    ) };
    patch.radioConfigurationBySession = Object.values(patch.parameterBatchesBySession[id]).reduce(applyNamedConfigurationBatch, state.radioConfigurationBySession);
    patch.tuningConfigurationBySession = Object.values(patch.parameterBatchesBySession[id]).reduce(applyNamedConfigurationBatch, state.tuningConfigurationBySession);
  }
  if (stopped && state.peersBySession[id]?.some(peer => peer.connected)) {
    patch.peersBySession = {
      ...state.peersBySession, [id]: state.peersBySession[id].map(peer => peer.connected
        ? { ...peer, connected: false, disconnectedAtMs: Date.now() } : peer)
    };
  }
  if (file && event.status === 'loading') {
    patch.rawFramesBySession = { ...state.rawFramesBySession, [id]: RawFrameBuffer.empty };
    patch.logsBySession = { ...state.logsBySession, [id]: [] };
    patch.sessionStartedAtMsById = { ...state.sessionStartedAtMsById, [id]: 0 };
  } else if (starting && state.sessionsById[id].parser.id === 'terminal') {
    patch.rawFramesBySession = { ...state.rawFramesBySession, [id]: RawFrameBuffer.empty };
  }
  if (event.status === 'connected') patch.sessionStartedAtMsById = { ...state.sessionStartedAtMsById, [id]: Date.now() };
  if (file && event.status === 'ready' && state.plotUiBySession[id]) {
    patch.plotUiBySession = { ...state.plotUiBySession, [id]: pausePlotUiCharts(state.plotUiBySession[id]) };
  }
  if (event.status === 'error' && event.message) {
    patch.workspaceErrorsBySession = { ...state.workspaceErrorsBySession, [id]: event.message };
  } else if (['connected', 'ready', 'idle'].includes(event.status)) {
    patch.workspaceErrorsBySession = withoutKey(state.workspaceErrorsBySession, id);
  }
  return patch;
}
