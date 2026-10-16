import { sessionBufferLimits } from '../../models/bufferLimits';
import { estimatedBytes, trimRawHistory } from './cacheMemory';
import type { SessionState } from './types';

export interface CacheUsage {
  estimatedBytes: number;
  samples: number;
  rawFrames: number;
  evictedSamples: number;
  evictedRawFrames: number;
}

const telemetryMaps = [
  'rawFramesBySession', 'channelSamplesBySession', 'decodedGroupsBySession', 'logsBySession',
  'channelDescriptorsBySession', 'mavlinkParamsBySession', 'mavlinkAutopilotVersionsBySession',
  'mavlinkProtocolStatsBySession', 'peersBySession', 'remoteLogCatalogBySession',
  'remoteLogDownloadsBySession', 'remoteLogDeletesBySession',
] as const;

function usage(state: SessionState, id: string): CacheUsage {
  const buffers = Object.values(state.channelSamplesBySession[id] ?? {});
  return {
    estimatedBytes: buffers.reduce((sum, buffer) => sum + buffer.estimatedBytes, 0)
      + telemetryMaps.filter(key => key !== 'channelSamplesBySession')
        .reduce((sum, key) => sum + (state[key][id] === undefined ? 0 : estimatedBytes(state[key][id])), 0),
    samples: buffers.reduce((sum, buffer) => sum + buffer.length, 0),
    rawFrames: state.rawFramesBySession[id]?.length ?? 0,
    evictedSamples: state.cacheUsageBySession[id]?.evictedSamples ?? 0,
    evictedRawFrames: state.cacheUsageBySession[id]?.evictedRawFrames ?? 0,
  };
}

function trimLiveHistory(state: SessionState, id: string, excess: number): SessionState {
  if (state.sessionsById[id].transport.kind === 'file') return state;
  const frames = state.rawFramesBySession[id] ?? [];
  const trimmed = trimRawHistory(frames, excess);
  excess -= trimmed.freed;
  let samples = state.channelSamplesBySession[id] ?? {};
  let evictedSamples = 0;
  // Trim the oldest channel history first; retain current data when possible.
  const ordered = Object.entries(samples).sort(([, a], [, b]) => (a.at(0)?.timestampMs ?? Infinity) - (b.at(0)?.timestampMs ?? Infinity));
  for (const [key, buffer] of ordered) {
    if (excess <= 0) break;
    // Retained buffers share chunks; release whole chunks to free actual backing arrays.
    const count = Math.min(buffer.length, (Math.ceil(excess / buffer.bytesPerSample / 1024) + 1) * 1024);
    const next = buffer.retainLast(buffer.length - count);
    if (!evictedSamples) samples = { ...samples };
    samples[key] = next;
    evictedSamples += count;
    excess -= buffer.estimatedBytes - next.estimatedBytes;
  }
  const old = state.cacheUsageBySession[id] ?? usage(state, id);
  return {
    ...state,
    rawFramesBySession: trimmed.frames === frames ? state.rawFramesBySession : { ...state.rawFramesBySession, [id]: trimmed.frames },
    channelSamplesBySession: samples === state.channelSamplesBySession[id] ? state.channelSamplesBySession : { ...state.channelSamplesBySession, [id]: samples },
    cacheUsageBySession: {
      ...state.cacheUsageBySession, [id]: {
        ...old,
        evictedSamples: old.evictedSamples + evictedSamples,
        evictedRawFrames: old.evictedRawFrames + frames.length - trimmed.frames.length,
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
    const samples = state.channelSamplesBySession[id];
    if (frames && frames.length > limits.rawFrames) state = {
      ...state,
      rawFramesBySession: { ...state.rawFramesBySession, [id]: frames.slice(-limits.rawFrames) },
    };
    if (logs && logs.length > limits.logs) state = { ...state, logsBySession: { ...state.logsBySession, [id]: logs.slice(-limits.logs) } };
    if (groups && Object.keys(groups).length > limits.decodedMessages) state = {
      ...state, decodedGroupsBySession: {
        ...state.decodedGroupsBySession,
        [id]: Object.fromEntries(Object.entries(groups).sort(([, a], [, b]) => b.lastSeenMs - a.lastSeenMs).slice(0, limits.decodedMessages)),
      }
    };
    if (samples && Object.values(samples).some(buffer => buffer.length > limits.numericSamplesPerChannel)) state = {
      ...state,
      channelSamplesBySession: {
        ...state.channelSamplesBySession,
        [id]: Object.fromEntries(Object.entries(samples).map(([key, buffer]) => [key, buffer.retainLast(limits.numericSamplesPerChannel)])),
      },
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
    let reading = usage(state, id);
    const limit = sessionBufferLimits(state.sessionsById[id]).memoryBytes;
    if (reading.estimatedBytes > limit) {
      state = trimLiveHistory(state, id, reading.estimatedBytes - limit + Math.min(limit / 20, 1024 * 1024));
      reading = usage(state, id);
      if (reading.estimatedBytes > limit) {
        state = rejectSessionData(state, id, `Session cache exceeds ${Math.round(limit / 1048576)} MiB. Data collection stopped; source files are unchanged.`);
        reading = usage(state, id);
      }
    }
    readings[id] = reading;
  }
  let total = Object.values(readings).reduce((sum, item) => sum + item.estimatedBytes, 0);
  const receivedData = (id: string) => telemetryMaps.some(key => previous[key][id] !== candidate[key][id]);
  for (const id of [...state.sessionOrder].sort((a, b) => Number(receivedData(a)) - Number(receivedData(b))
    || (readings[b]?.estimatedBytes ?? 0) - (readings[a]?.estimatedBytes ?? 0))) {
    if (total <= state.cacheBudgetBytes) break;
    if (!readings[id]) continue;
    state = trimLiveHistory(state, id, total - state.cacheBudgetBytes + 1024 * 1024);
    const next = usage(state, id);
    total += next.estimatedBytes - readings[id].estimatedBytes;
    readings[id] = next;
  }
  // Files are never silently shortened to satisfy a memory budget.
  for (const id of [...state.sessionOrder].reverse()) {
    if (total <= state.cacheBudgetBytes) break;
    if (!readings[id]) continue;
    if (previous.cacheBudgetBytes === candidate.cacheBudgetBytes && !telemetryMaps.some(key => previous[key][id] !== candidate[key][id]) && previous.sessionsById[id] === candidate.sessionsById[id]) continue;
    state = rejectSessionData(state, id, `Total session cache exceeds ${Math.round(state.cacheBudgetBytes / 1048576)} MiB. Close an unused session and reopen this source.`);
    const next = usage(state, id);
    total += next.estimatedBytes - readings[id].estimatedBytes;
    readings[id] = next;
  }
  return { ...state, cacheUsageBySession: readings, cacheEstimatedBytes: total };
}
