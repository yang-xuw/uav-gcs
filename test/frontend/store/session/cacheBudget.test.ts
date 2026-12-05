import { MIB } from '@src/models/bufferLimits';
import type { SessionConfig } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it } from 'vitest';
import { sampleBatches } from '../../fixtures/channelSamples';

const config = (id: string): SessionConfig => ({
  id,
  name: id,
  parser: { id: 'line-csv' },
  transport: { kind: 'tcp-client', host: 'localhost', port: 1 },
});
const samples = (id: string, count: number) => Array.from({ length: count }, (_, index) => ({ sessionId: id, channelKey: 'v', value: index, timestampMs: index }));
beforeEach(() => useSessionStore.setState(useSessionStore.getInitialState(), true));

describe('telemetry cache budgets', () => {
  it('loads a wide HLOG preview without expanding repeated sample identities beyond its budget', () => {
    useSessionStore.setState({ cacheBudgetBytes: 128 * MIB });
    const sessionId = '00000000-0000-4000-8000-000000000019';
    const store = useSessionStore.getState();
    store.addSession({
      id: sessionId, name: 'Wide HLOG', parser: { id: 'hlog' },
      transport: { kind: 'file', path: '/wide.hlog', readOnly: true },
    });
    for (let channel = 0; channel < 120; channel++) {
      const channelKey = `hlog.control_target.desired_angular_vel.${channel}`;
      store.applyChannelSamples(sampleBatches(Array.from({ length: 4000 }, (_, i) => ({ sessionId, channelKey, timestampMs: i * 10, value: i / 3 }))));
    }
    store.applySessionStatus({ sessionId, status: 'ready' });
    const state = useSessionStore.getState();
    expect(state.cacheErrorsBySession[sessionId]).toBeUndefined();
    expect(state.sessionStatusById[sessionId]).toBe('ready');
    expect(state.cacheUsageBySession[sessionId].samples).toBe(480000);
    expect(state.cacheEstimatedBytes).toBeLessThan(16 * MIB);
    expect(state.cacheUsageBySession[sessionId].evictedSamples).toBe(0);
  });
  it('uses normalized session limits for every history and persists changes in the configuration', () => {
    const store = useSessionStore.getState();
    store.addSession({
      ...config('s'),
      limits: { rawFrames: 100, logs: 2, decodedMessages: 2 },
    });
    store.applyChannelSamples(sampleBatches(samples('s', 300)));
    store.applyLogs(Array.from({ length: 10 }, (_, i) => ({ sessionId: 's', timestampMs: i, level: 'info', message: String(i) })));
    store.applyDecodedMessages(Array.from({ length: 10 }, (_, i) => ({ sessionId: 's', messageKey: String(i), messageName: String(i), timestampMs: i, fields: [] })));
    let state = useSessionStore.getState();
    expect(state.channelSamplesBySession.s.v.length).toBe(300);
    expect(state.logsBySession.s.map(log => log.message)).toEqual(['8', '9']);
    expect(Object.keys(state.decodedGroupsBySession.s)).toHaveLength(2);
    state.setRawFrameLimit('s', NaN);
    state = useSessionStore.getState();
    expect(state.sessionsById.s.limits?.rawFrames).toBeNull();
  });

  it('bounds live data by estimated bytes across multiple sessions and retains recent samples', () => {
    useSessionStore.setState({ cacheBudgetBytes: 384 * 1024 });
    const store = useSessionStore.getState();
    store.addSession(config('a')); store.addSession(config('b'));
    store.applyChannelSamples(sampleBatches(samples('a', 10000)));
    store.applyChannelSamples(sampleBatches(samples('b', 20000)));
    const state = useSessionStore.getState();
    expect(state.cacheEstimatedBytes).toBeLessThanOrEqual(384 * 1024);
    expect(state.channelSamplesBySession.b.v.at(-1)?.value).toBe(19999);
    expect(Object.values(state.cacheUsageBySession).reduce((sum, usage) => sum + usage.evictedSamples, 0)).toBeGreaterThan(0);
  });

  it('reclaims live history when available memory falls and retains the newest samples', () => {
    useSessionStore.setState({ cacheBudgetBytes: 32 * MIB });
    const store = useSessionStore.getState();
    store.addSession(config('s'));
    for (let start = 0; start < 1200000; start += 20000) {
      store.applyChannelSamples(sampleBatches(samples('s', 20000).map(sample => ({ ...sample, timestampMs: sample.timestampMs + start, value: sample.value + start }))));
    }
    let state = useSessionStore.getState();
    expect(state.channelSamplesBySession.s.v.length).toBe(1200000);
    expect(state.cacheUsageBySession.s.evictedSamples).toBe(0);
    useSessionStore.setState({ cacheBudgetBytes: 16 * MIB });
    state = useSessionStore.getState();
    expect(state.cacheEstimatedBytes).toBeLessThanOrEqual(16 * MIB);
    expect(state.cacheUsageBySession.s.evictedSamples).toBeGreaterThan(0);
    expect(state.channelSamplesBySession.s.v.at(-1)?.value).toBe(1199999);
  });

  it('preserves completed files under memory pressure but rejects a new file that cannot fit', () => {
    useSessionStore.setState({ cacheBudgetBytes: MIB });
    const store = useSessionStore.getState();
    const file = (id: string): SessionConfig => ({
      ...config(id),
      transport: { kind: 'file', path: `/${id}.ulg`, readOnly: true },
      parser: { id: 'ulg' },
    });
    store.addSession(file('opened'));
    store.applyChannelSamples(sampleBatches(samples('opened', 10000)));
    store.applySessionStatus({ sessionId: 'opened', status: 'ready' });
    const original = useSessionStore.getState().channelSamplesBySession.opened;
    useSessionStore.setState({ cacheBudgetBytes: 128 * 1024 });
    expect(useSessionStore.getState().channelSamplesBySession.opened).toBe(original);
    expect(useSessionStore.getState().sessionStatusById.opened).toBe('ready');
    store.addSession(file('new'));
    store.applyChannelSamples(sampleBatches(samples('new', 1000)));
    expect(useSessionStore.getState().sessionStatusById.new).toBe('error');
    expect(useSessionStore.getState().channelSamplesBySession.opened).toBe(original);
  });

  it('stops a file that cannot fit without silently truncating it or allowing ready to overwrite the error', () => {
    useSessionStore.setState({ cacheBudgetBytes: 128 * 1024 });
    const store = useSessionStore.getState();
    store.addSession({
      ...config('f'),
      transport: { kind: 'file', path: '/flight.ulg', readOnly: true },
      parser: { id: 'ulg' },
    });
    store.applyChannelSamples(sampleBatches(samples('f', 10000)));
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

it('keeps raw history beyond the old default, honours manual limits and reclaims under memory pressure', () => {
  const store = useSessionStore.getState();
  store.addSession(config('s'));
  const frames = Array.from({ length: 12000 }, (_, i) => ({
    sessionId: 's', frameId: String(i), timestampMs: i, direction: 'rx' as const,
    sizeBytes: 1, textPreview: 'a', hexPreview: '61', truncated: false,
  }));
  store.applyRawFrames(frames);
  const history = () => useSessionStore.getState().rawFramesBySession.s;
  expect(history()).toHaveLength(12000);
  store.setRawFrameLimit('s', 2_000_000);
  expect(useSessionStore.getState().sessionsById.s.limits?.rawFrames).toBe(1_000_000);
  store.setRawFrameLimit('s', 100);
  expect(history().at(0)).toBe(frames[11900]);
  store.setRawFrameLimit('s', null);
  store.applyRawFrames(frames);
  expect(history()).toHaveLength(12100);
  useSessionStore.setState({ cacheBudgetBytes: 4 * MIB });
  expect(history().length).toBeLessThan(12100);
  expect(history().at(-1)).toBe(frames.at(-1));
  expect(useSessionStore.getState().cacheEstimatedBytes).toBeLessThanOrEqual(4 * MIB);
});

it('reclaims older live decoded records within the shared byte budget and keeps the latest summary', () => {
  const store = useSessionStore.getState();
  store.addSession(config('s'));
  const messages = Array.from({ length: 8192 }, (_, i) => ({
    sessionId: 's', messageKey: 'sensor', messageName: 'sensor', timestampMs: i,
    fields: [{ kind: 'number' as const, key: 'value', value: i }],
  }));
  store.applyDecodedMessages(messages);
  const before = useSessionStore.getState();
  expect(before.messageHistoryBySession.s.length).toBe(messages.length);
  useSessionStore.setState({ cacheBudgetBytes: Math.floor(before.cacheEstimatedBytes * 0.7) });
  const after = useSessionStore.getState();
  const retained = after.messageHistoryBySession.s;
  expect(retained.length).toBeGreaterThan(0);
  expect(retained.at(-1)).toBe(messages.at(-1));
  expect(retained.at(0)?.timestampMs).toBe(messages.length - retained.length);
  expect(after.cacheUsageBySession.s.evictedMessages).toBeGreaterThan(0);
  expect(after.cacheEstimatedBytes).toBeLessThanOrEqual(after.cacheBudgetBytes!);
  expect(after.decodedGroupsBySession.s.sensor.count).toBe(messages.length);
});
