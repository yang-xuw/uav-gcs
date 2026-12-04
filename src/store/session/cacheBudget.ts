import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import { sessionBufferLimits } from '../../models/bufferLimits';
import { estimatedBytes } from '../../data/estimatedBytes';
import type { SessionState } from './types';

export interface CacheUsage {
  estimatedBytes: number;
  samples: number;
  rawFrames: number;
  evictedSamples: number;
  evictedRawFrames: number;
  evictedMessages: number;
}

const telemetryMaps = [
  'rawFramesBySession', 'messageHistoryBySession', 'channelSamplesBySession', 'decodedGroupsBySession', 'logsBySession',
  'channelDescriptorsBySession', 'mavlinkParamsBySession', 'mavlinkAutopilotVersionsBySession',
  'mavlinkProtocolStatsBySession', 'peersBySession', 'remoteLogCatalogBySession',
  'remoteLogDownloadsBySession', 'remoteLogDeletesBySession',
  'mavlinkShellOutputBySession',
  'parameterActivityBySession',
  'parameterDefinitionsBySession',
  'logParameterSnapshotsBySession', 'pendingLogParameterSnapshotBySession',
  'parameterBatchesBySession', 'configurationBySession', 'radioConfigurationBySession', 'tuningConfigurationBySession', 'tuningTelemetryBySession', 'hammerDevicesBySession', 'messageIntervalsBySession',
] as const;

function usage(state: SessionState, id: string): CacheUsage {
  const tuning = state.tuningTelemetryBySession[id];
  const buffers = [...Object.values(state.channelSamplesBySession[id] ?? {}), ...Object.values(tuning?.samples ?? {})];
  return {
    estimatedBytes: buffers.reduce((sum, buffer) => sum + buffer.estimatedBytes, 0)
      + (tuning ? estimatedBytes(tuning.angles) + estimatedBytes(tuning.timing) + Object.keys(tuning.samples).reduce((sum, key) => sum + 32 + key.length * 2, 0) : 0)
      + (state.messageHistoryBySession[id]?.estimatedBytes ?? 0)
      + (state.rawFramesBySession[id]?.estimatedBytes ?? 0)
      + telemetryMaps.filter(key => key !== 'messageHistoryBySession' && key !== 'rawFramesBySession' && key !== 'channelSamplesBySession' && key !== 'tuningTelemetryBySession')
        .reduce((sum, key) => sum + (state[key][id] === undefined ? 0 : estimatedBytes(state[key][id])), 0),
    samples: buffers.reduce((sum, buffer) => sum + buffer.length, 0),
    rawFrames: state.rawFramesBySession[id]?.length ?? 0,
    evictedSamples: state.cacheUsageBySession[id]?.evictedSamples ?? 0,
    evictedMessages: state.cacheUsageBySession[id]?.evictedMessages ?? 0,
    evictedRawFrames: state.cacheUsageBySession[id]?.evictedRawFrames ?? 0,
  };
}

function trimLiveHistory(state: SessionState, id: string, excess: number): SessionState {
  if (state.sessionsById[id].transport.kind === 'file') return state;
  const frames = state.rawFramesBySession[id] ?? RawFrameBuffer.empty;
  const trimmed = frames.releaseOldest(excess);
  excess -= frames.estimatedBytes - trimmed.estimatedBytes;
  const history = state.messageHistoryBySession[id];
  let evictedMessages = 0;
  if (history && excess > 0) {
    const retained = history.releaseOldest(excess);
    evictedMessages = history.length - retained.length;
    excess -= history.estimatedBytes - retained.estimatedBytes;
    state = { ...state, messageHistoryBySession: { ...state.messageHistoryBySession, [id]: retained } };
  }
  const shell = state.mavlinkShellOutputBySession[id] ?? [];
  let droppedShell = 0;
  while (droppedShell < shell.length && excess > 0) excess -= 8 + estimatedBytes(shell[droppedShell++]);
  if (droppedShell) state = {
    ...state,
    mavlinkShellOutputBySession: { ...state.mavlinkShellOutputBySession, [id]: shell.slice(droppedShell) },
  };
  let samples = state.channelSamplesBySession[id] ?? {};
  const tuning = state.tuningTelemetryBySession[id];
  let responseSamples = tuning?.samples ?? {};
  let evictedSamples = 0;
  // Trim the oldest channel history first; retain current data when possible.
  const ordered = [...Object.entries(samples).map(([key, buffer]) => ({ key, buffer, response: false })),
    ...Object.entries(responseSamples).map(([key, buffer]) => ({ key, buffer, response: true }))]
    .sort((a, b) => (a.buffer.at(0)?.timestampMs ?? Infinity) - (b.buffer.at(0)?.timestampMs ?? Infinity));
  for (const { key, buffer, response } of ordered) {
    if (excess <= 0) break;
    // Retained buffers share chunks; release whole chunks to free actual backing arrays.
    const count = Math.min(buffer.length, (Math.ceil(excess / buffer.bytesPerSample / 1024) + 1) * 1024);
    const next = buffer.retainLast(buffer.length - count);
    if (response) {
      if (responseSamples === tuning?.samples) responseSamples = { ...responseSamples };
      responseSamples[key] = next;
    } else {
      if (samples === state.channelSamplesBySession[id]) samples = { ...samples };
      samples[key] = next;
    }
    evictedSamples += count;
    excess -= buffer.estimatedBytes - next.estimatedBytes;
  }
  const old = state.cacheUsageBySession[id] ?? usage(state, id);
  return {
    ...state,
    rawFramesBySession: trimmed === frames ? state.rawFramesBySession : { ...state.rawFramesBySession, [id]: trimmed },
    channelSamplesBySession: samples === state.channelSamplesBySession[id] ? state.channelSamplesBySession : { ...state.channelSamplesBySession, [id]: samples },
    tuningTelemetryBySession: !tuning || responseSamples === tuning.samples ? state.tuningTelemetryBySession : { ...state.tuningTelemetryBySession, [id]: { ...tuning, samples: responseSamples } },
    cacheUsageBySession: {
      ...state.cacheUsageBySession, [id]: {
        ...old,
        evictedMessages: old.evictedMessages + evictedMessages,
        evictedSamples: old.evictedSamples + evictedSamples,
        evictedRawFrames: old.evictedRawFrames + frames.length - trimmed.length,
      }
    },
  };
}

function clearTelemetry(state: SessionState, id: string): Partial<SessionState> {
  return Object.fromEntries(telemetryMaps.map(key => {
    if (state[key][id] === undefined) return [key, state[key]];
    const entries = { ...state[key] };
    delete entries[id];
    return [key, entries];
  }));
}

function rejectSessionData(state: SessionState, id: string, message: string): SessionState {
  return {
    ...state, ...clearTelemetry(state, id),
    cacheErrorsBySession: { ...state.cacheErrorsBySession, [id]: message },
    sessionStatusById: { ...state.sessionStatusById, [id]: 'error' },
    sessionStatusMessageById: { ...state.sessionStatusMessageById, [id]: message },
    workspaceErrorsBySession: { ...state.workspaceErrorsBySession, [id]: message },
  };
}

function applyConfiguredLimits(previous: SessionState, state: SessionState): SessionState {
  for (const id of state.sessionOrder) {
    const config = state.sessionsById[id];
    if (!config || config === previous.sessionsById[id]) continue;
    const limits = sessionBufferLimits(config);
    const frames = state.rawFramesBySession[id];
    const logs = state.logsBySession[id];
    const groups = state.decodedGroupsBySession[id];
    if (frames && limits.rawFrames !== null && frames.length > limits.rawFrames) state = {
      ...state,
      rawFramesBySession: { ...state.rawFramesBySession, [id]: frames.retainLast(limits.rawFrames) },
    };
    if (logs && logs.length > limits.logs) state = { ...state, logsBySession: { ...state.logsBySession, [id]: logs.slice(-limits.logs) } };
    if (groups && Object.keys(groups).length > limits.decodedMessages) state = {
      ...state, decodedGroupsBySession: {
        ...state.decodedGroupsBySession,
        [id]: Object.fromEntries(Object.entries(groups).sort(([, a], [, b]) => b.lastSeenMs - a.lastSeenMs).slice(0, limits.decodedMessages)),
      }
    };
  }
  return state;
}

/** Runs at the store boundary, including archive restore and configuration updates. */
export function enforceCacheBudget(previous: SessionState, candidate: SessionState): SessionState {
  const changed = previous.sessionsById !== candidate.sessionsById || previous.cacheBudgetBytes !== candidate.cacheBudgetBytes
    || telemetryMaps.some(key => previous[key] !== candidate[key]);
  if (!changed) return candidate;
  let state = candidate;
  // Other batchers may already contain accepted events from a failed load.
  // Only a new connecting/loading lifecycle clears the error and admits data.
  for (const id of Object.keys(previous.cacheErrorsBySession)) {
    if (state.cacheErrorsBySession[id]) state = { ...state, ...clearTelemetry(state, id) };
  }
  state = applyConfiguredLimits(previous, state);
  const readings: Record<string, CacheUsage> = {};
  for (const id of state.sessionOrder) {
    if (!state.sessionsById[id]) continue;
    readings[id] = usage(state, id);
  }
  let total = Object.values(readings).reduce((sum, item) => sum + item.estimatedBytes, 0);
  // Native connection/archive entry points obtain a measurement before admitting data.
  // Browser previews and pure store tests can run without an OS memory provider.
  const budget = state.cacheBudgetBytes ?? Infinity;
  const receivedData = (id: string) => telemetryMaps.some(key => previous[key][id] !== candidate[key][id]);
  for (const id of [...state.sessionOrder].sort((a, b) => Number(receivedData(a)) - Number(receivedData(b))
    || (readings[b]?.estimatedBytes ?? 0) - (readings[a]?.estimatedBytes ?? 0))) {
    if (total <= budget) break;
    if (!readings[id]) continue;
    state = trimLiveHistory(state, id, total - budget + 1024 * 1024);
    const next = usage(state, id);
    total += next.estimatedBytes - readings[id].estimatedBytes;
    readings[id] = next;
  }
  // Stop new growth; a memory reading alone must never delete a completed file.
  for (const id of [...state.sessionOrder].reverse()) {
    if (total <= budget) break;
    if (!readings[id]) continue;
    if (readings[id].estimatedBytes <= (previous.cacheUsageBySession[id]?.estimatedBytes ?? 0)) continue;
    const memory = state.resourceStats?.memory;
    const detail = memory ? ` System available: ${Math.round(memory.availableBytes / 1048576)} MiB; reserved: ${Math.round(memory.reserveBytes / 1048576)} MiB.` : '';
    state = rejectSessionData(state, id, `Session cache exceeds the current available memory budget (${Math.round(budget / 1048576)} MiB).${detail} Close other logs or applications and retry.`);
    const next = usage(state, id);
    total += next.estimatedBytes - readings[id].estimatedBytes;
    readings[id] = next;
  }
  return { ...state, cacheUsageBySession: readings, cacheEstimatedBytes: total };
}
