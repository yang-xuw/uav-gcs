import { MIB, sessionBufferLimits } from '@src/models/bufferLimits';
import type { SessionConfig } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it } from 'vitest';

const config = (id: string): SessionConfig => ({
  id,
  name: id,
  parser: { id: 'line-csv' },
  transport: { kind: 'tcp-client', host: 'localhost', port: 1 },
});
const samples = (id: string, count: number) => Array.from({ length: count }, (_, index) => ({ sessionId: id, channelKey: 'v', value: index, timestampMs: index }));
beforeEach(() => useSessionStore.setState(useSessionStore.getInitialState(), true));

describe('telemetry cache budgets', () => {
  it('uses normalized session limits for every history and persists changes in the configuration', () => {
    const store = useSessionStore.getState();
    store.addSession({
      ...config('s'),
      limits: { numericSamplesPerChannel: 100, rawFrames: 100, logs: 2, decodedMessages: 2 },
    });
    store.applyChannelSamples(samples('s', 300));
    store.applyLogs(Array.from({ length: 10 }, (_, i) => ({ sessionId: 's', timestampMs: i, level: 'info', message: String(i) })));
    store.applyDecodedMessages(Array.from({ length: 10 }, (_, i) => ({ sessionId: 's', messageKey: String(i), messageName: String(i), timestampMs: i, fields: [] })));
    let state = useSessionStore.getState();
    expect(state.channelSamplesBySession.s.v.length).toBe(100);
    expect(state.logsBySession.s.map(log => log.message)).toEqual(['8', '9']);
    expect(Object.keys(state.decodedGroupsBySession.s)).toHaveLength(2);
    state.setRawFrameLimit('s', NaN);
    state = useSessionStore.getState();
    expect(state.sessionsById.s.limits?.rawFrames).toBe(10000);
    state.setChannelSampleLimit('s', 200);
    expect(sessionBufferLimits(useSessionStore.getState().sessionsById.s).numericSamplesPerChannel).toBe(200);
  });

  it('bounds live data by estimated bytes across multiple sessions and retains recent samples', () => {
    useSessionStore.setState({ cacheBudgetBytes: 2 * MIB });
    const store = useSessionStore.getState();
    store.addSession(config('a')); store.addSession(config('b'));
    store.applyChannelSamples(samples('a', 10000));
    store.applyChannelSamples(samples('b', 20000));
    const state = useSessionStore.getState();
    expect(state.cacheEstimatedBytes).toBeLessThanOrEqual(2 * MIB);
    expect(state.channelSamplesBySession.b.v.at(-1)?.value).toBe(19999);
    expect(Object.values(state.cacheUsageBySession).reduce((sum, usage) => sum + usage.evictedSamples, 0)).toBeGreaterThan(0);
  });

  it('enforces a smaller session budget and applies lower configured counts immediately', () => {
    const store = useSessionStore.getState();
    store.addSession({ ...config('s'), limits: { memoryBytes: 16 * MIB } });
    store.applyChannelSamples(samples('s', 100000));
    let state = useSessionStore.getState();
    expect(state.cacheEstimatedBytes).toBeLessThanOrEqual(16 * MIB);
    expect(state.cacheUsageBySession.s.evictedSamples).toBeGreaterThan(0);
    state.replaceSession({ ...config('s'), limits: { numericSamplesPerChannel: 100 } });
    state = useSessionStore.getState();
    expect(state.channelSamplesBySession.s.v.length).toBe(100);
    expect(state.channelSamplesBySession.s.v.at(-1)?.value).toBe(99999);
    expect(state.sessionsById.s.limits?.memoryBytes).toBe(16 * MIB);
  });

  it('stops a file that cannot fit without silently truncating it or allowing ready to overwrite the error', () => {
    useSessionStore.setState({ cacheBudgetBytes: MIB });
    const store = useSessionStore.getState();
    store.addSession({
      ...config('f'),
      transport: { kind: 'file', path: '/flight.ulg', readOnly: true },
      parser: { id: 'ulg' },
    });
    store.applyChannelSamples(samples('f', 10000));
    store.applySessionStatus({ sessionId: 'f', status: 'ready' });
    let state = useSessionStore.getState();
    expect(state.sessionStatusById.f).toBe('error');
    expect(state.cacheErrorsBySession.f).toContain('cache');
    expect(state.channelSamplesBySession.f).toBeUndefined();
    expect(state.sessionsById.f.transport).toEqual({ kind: 'file', path: '/flight.ulg', readOnly: true });
    // A different batcher can flush after the sample batch rejected this file.
    state.applyLogs([{ sessionId: 'f', timestampMs: 1, level: 'info', message: 'late buffered log' }]);
    expect(useSessionStore.getState().logsBySession.f).toBeUndefined();
    state.applySessionStatus({ sessionId: 'f', status: 'loading' });
    state = useSessionStore.getState();
    expect(state.cacheErrorsBySession.f).toBeUndefined();
    state.removeSessionDef('f');
    expect(useSessionStore.getState().cacheEstimatedBytes).toBe(0);
  });
});
