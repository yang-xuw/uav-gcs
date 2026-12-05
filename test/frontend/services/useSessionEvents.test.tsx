import { useSessionEvents } from '@src/services/useSessionEvents';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sampleBatches } from '../fixtures/channelSamples';
import { logParameterSnapshots } from '../fixtures/logParameters.generated';

// The native session stream is one Tauri channel carrying JSON events and binary sample frames.
const stream = vi.hoisted(() => ({ channel: null as { onmessage: (message: unknown) => void; } | null }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    onmessage: (message: unknown) => void;
    constructor(onmessage: (message: unknown) => void) { this.onmessage = onmessage; }
  },
  invoke: vi.fn(async (command: string, args?: { channel?: { onmessage: (message: unknown) => void; }; }) => {
    if (command === 'subscribe_session_events') stream.channel = args!.channel!;
    return [];
  }),
}));
const deliver = (message: unknown) => stream.channel!.onmessage(message);

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({
    id: 's',
    name: 's',
    parser: { id: 'ulg' },
    transport: { kind: 'file', path: '/test.ulg', readOnly: true },
  });
});

describe('session event ordering', () => {
  it('rejects snapshot chunks from an earlier file load without mixing parameters across generations', async () => {
    renderHook(() => useSessionEvents());
    await act(async () => {});
    const send = (generation: number, name: string, payload: unknown) => deliver({ sessionId: 's', generation, name, payload });
    const snapshot = { ...logParameterSnapshots[0], sessionId: 's' };
    act(() => {
      send(1, 'session-log-parameter-snapshot', { ...snapshot, totalCount: 9, offset: 0, parameters: snapshot.parameters.slice(0, 3) });
      send(2, 'session-status', { sessionId: 's', status: 'loading' });
      send(1, 'session-log-parameter-snapshot', { ...snapshot, totalCount: 9, offset: 3, parameters: snapshot.parameters.slice(3) });
      expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toBeUndefined();
      send(2, 'session-log-parameter-snapshot', { ...snapshot, totalCount: 9, offset: 0 });
      send(2, 'session-status', { sessionId: 's', status: 'ready' });
    });
    expect(useSessionStore.getState().logParameterSnapshotsBySession.s).toEqual([snapshot]);
    expect(useSessionStore.getState().mavlinkParamsBySession.s).toEqual({});
    expect(useSessionStore.getState().decodedGroupsBySession.s).toEqual({});
  });
  it('rejects shell output from a previous connection and clears it on reconnect', async () => {
    renderHook(() => useSessionEvents());
    await act(async () => { });
    const send = (generation: number, name: string, payload: unknown) => deliver({ sessionId: 's', generation, name, payload });
    const chunk = (shellId: string) => [{ sessionId: 's', shellId, sequence: 1, data: [65] }];
    act(() => {
      send(1, 'session-mavlink-shell-output', chunk('old'));
      send(2, 'session-status', { sessionId: 's', status: 'connecting' });
      send(1, 'session-mavlink-shell-output', chunk('old'));
      send(2, 'session-mavlink-shell-output', chunk('current'));
    });
    expect(useSessionStore.getState().mavlinkShellOutputBySession.s.map(item => item.shellId)).toEqual(['current']);
  });
  it('applies pending sample batches before marking a file ready', async () => {
    renderHook(() => useSessionEvents());
    await act(async () => { });
    act(() => {
      deliver({
        sessionId: 's',
        generation: 1,
        name: 'session-channel-samples',
        payload: sampleBatches([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 5 }]),
      });
      expect(useSessionStore.getState().channelSamplesBySession.s).toBeUndefined();
      deliver({
        sessionId: 's',
        generation: 1,
        name: 'session-status',
        payload: { sessionId: 's', status: 'ready' },
      });
    });
    expect(useSessionStore.getState().channelSamplesBySession.s.v.at(-1)?.value).toBe(5);
    expect(useSessionStore.getState().sessionStatusById.s).toBe('ready');
  });

  it('flushes old samples before a reload clears the preceding connection', async () => {
    renderHook(() => useSessionEvents());
    await act(async () => { });
    act(() => {
      deliver({
        sessionId: 's',
        generation: 1,
        name: 'session-channel-samples',
        payload: sampleBatches([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 5 }]),
      });
      deliver({
        sessionId: 's',
        generation: 1,
        name: 'session-status',
        payload: { sessionId: 's', status: 'loading' },
      });
    });
    expect(useSessionStore.getState().channelSamplesBySession.s).toEqual({});
  });
});

it('rejects delayed data and status from a previous connection generation', async () => {
  renderHook(() => useSessionEvents());
  await act(async () => { });
  const send = (generation: number, name: string, payload: unknown) => deliver({ sessionId: 's', generation, name, payload });
  act(() => {
    send(1, 'session-channel-samples', sampleBatches([{ sessionId: 's', channelKey: 'v', value: 1, timestampMs: 1 }]));
    send(2, 'session-status', { sessionId: 's', status: 'loading' });
    send(2, 'session-channel-samples', sampleBatches([{ sessionId: 's', channelKey: 'v', value: 2, timestampMs: 2 }]));
    send(1, 'session-channel-samples', sampleBatches([{ sessionId: 's', channelKey: 'v', value: 999, timestampMs: 3 }]));
    send(2, 'session-status', { sessionId: 's', status: 'ready' });
    send(1, 'session-status', { sessionId: 's', status: 'error', message: 'old failure' });
  });
  const state = useSessionStore.getState();
  expect(state.sessionStatusById.s).toBe('ready');
  expect(state.sessionGenerationById.s).toBe(2);
  expect(state.channelSamplesBySession.s.v.toArray().map(sample => sample.value)).toEqual([2]);
  expect(state.workspaceErrorsBySession.s).toBeUndefined();
});

it('keeps mixed multi-peer batches isolated across reconnects and session removal', async () => {
  renderHook(() => useSessionEvents());
  await act(async () => { });
  const send = (generation: number, name: string, payload: unknown) => deliver({ sessionId: 's', generation, name, payload });
  act(() => {
    for (let generation = 1; generation <= 20; generation++) {
      send(generation, 'session-status', { sessionId: 's', status: 'loading' });
      send(generation, 'session-channel-samples', sampleBatches(Array.from({ length: 4000 }, (_, i) => ({
        sessionId: 's', peerId: `p${i % 4}`, channelKey: `peer:p${i % 4}:v`, timestampMs: i, value: generation,
      }))));
      send(generation, 'session-status', { sessionId: 's', status: 'ready' });
    }
  });
  const samples = useSessionStore.getState().channelSamplesBySession.s;
  expect(Object.keys(samples)).toHaveLength(4);
  for (const series of Object.values(samples)) {
    expect(series.length).toBe(1000);
    expect(series.at(0)?.value).toBe(20);
    expect(series.at(-1)?.value).toBe(20);
  }
  act(() => {
    useSessionStore.getState().removeSessionDef('s');
    send(20, 'session-status', { sessionId: 's', status: 'ready' });
    send(20, 'session-channel-samples', sampleBatches([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 9 }]));
  });
  expect(useSessionStore.getState().channelSamplesBySession.s).toBeUndefined();
  expect(useSessionStore.getState().sessionGenerationById.s).toBeUndefined();
});

it('accepts the Rust-generated event contracts through the real frontend event bridge', async () => {
  const { channelSampleFrames, sessionEvents, sessionConfigs } = await import('../fixtures/sessionContracts.generated');
  useSessionStore.getState().replaceSession(sessionConfigs[0]);
  renderHook(() => useSessionEvents());
  await act(async () => { });
  act(() => {
    for (const payload of sessionEvents) deliver(payload);
    for (const frame of channelSampleFrames) deliver(new Uint8Array(frame).buffer);
    deliver({
      sessionId: 's',
      generation: 2,
      name: 'session-status',
      payload: { sessionId: 's', status: 'connected' },
    });
  });
  const state = useSessionStore.getState();
  expect(state.rawFramesBySession.s.at(0)?.frameId).toBe('2:1');
  // One channel can continue across frames from different peers without losing identity.
  expect(state.channelSamplesBySession.s.v.toArray()).toEqual([
    { sessionId: 's', peerId: 'p', peerAddr: '127.0.0.1:1', channelKey: 'v', timestampMs: 1.125, value: 1.25 },
    { sessionId: 's', channelKey: 'v', timestampMs: 2, value: 3.5 },
  ]);
  const temperature = state.channelSamplesBySession.s['peer:p:温度'].toArray();
  expect(temperature.map(sample => sample.timestampMs)).toEqual([1000.001, 1000.002]);
  expect(Object.is(temperature[0].value, -0)).toBe(true);
  expect(temperature[1].value).toBe(5e-324);
  expect(state.decodedGroupsBySession.s.m.lastMessage.fields).toHaveLength(4);
  expect(Object.values(state.mavlinkParamsBySession.s)[0].name).toBe('GAIN');
  expect(state.mavlinkShellOutputBySession.s[0].data).toEqual([110, 115, 104, 62, 32]);
  expect(state.remoteLogDownloadsBySession.s.p.state).toBe('error');
});

it('acknowledges telemetry only after the store has applied its batch', async () => {
  const { invoke } = await import('@tauri-apps/api/core');
  renderHook(() => useSessionEvents());
  await act(async () => { });
  vi.mocked(invoke).mockClear();
  act(() => {
    deliver({
      sessionId: 's', generation: 1, deliveryId: 7,
      name: 'session-channel-samples', payload: sampleBatches([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 5 }]),
    });
  });
  expect(invoke).not.toHaveBeenCalledWith('acknowledge_session_events', expect.anything());
  await act(async () => {
    deliver({
      sessionId: 's',
      generation: 1,
      name: 'session-status',
      payload: { sessionId: 's', status: 'ready' },
    });
  });
  expect(useSessionStore.getState().channelSamplesBySession.s.v.at(0)?.value).toBe(5);
  expect(invoke).toHaveBeenCalledWith('acknowledge_session_events', {
    acknowledgements: [{ deliveryId: 7, error: undefined }],
    frontendCacheBytes: useSessionStore.getState().cacheEstimatedBytes,
  });
});

it('applies and acknowledges large sample deliveries without waiting for the batch timer', async () => {
  const { invoke } = await import('@tauri-apps/api/core');
  renderHook(() => useSessionEvents());
  await act(async () => { });
  vi.mocked(invoke).mockClear();
  // A file load fills half of the native per-worker window (8 MiB) with four frames.
  const frame = (deliveryId: number, start: number) => ({
    sessionId: 's', generation: 1, deliveryId, name: 'session-channel-samples',
    payload: [{ sessionId: 's', channelKey: 'v', numbers: Float64Array.from({ length: 131_072 }, (_, index) => start + index) }],
  });
  await act(async () => {
    for (let index = 0; index < 3; index++) deliver(frame(index + 1, index * 131_072));
  });
  expect(useSessionStore.getState().channelSamplesBySession.s).toBeUndefined();
  await act(async () => { deliver(frame(4, 3 * 131_072)); });
  expect(useSessionStore.getState().channelSamplesBySession.s.v.length).toBe(262_144);
  expect(useSessionStore.getState().channelSamplesBySession.s.v.timeOrdered).toBe(true);
  expect(invoke).toHaveBeenCalledWith('acknowledge_session_events', {
    acknowledgements: [1, 2, 3, 4].map(deliveryId => ({ deliveryId, error: undefined })),
    frontendCacheBytes: useSessionStore.getState().cacheEstimatedBytes,
  });
});

it('rejects a file over budget through its acknowledgement and discards later batches', async () => {
  const { invoke } = await import('@tauri-apps/api/core');
  useSessionStore.setState({ cacheBudgetBytes: 128 * 1024 });
  renderHook(() => useSessionEvents());
  await act(async () => { });
  vi.mocked(invoke).mockClear();
  await act(async () => {
    deliver({
      sessionId: 's', generation: 1, deliveryId: 8,
      name: 'session-channel-samples',
      payload: sampleBatches(Array.from({ length: 10000 }, (_, i) => ({ sessionId: 's', channelKey: 'v', timestampMs: i, value: i }))),
    });
    deliver({
      sessionId: 's',
      generation: 1,
      name: 'session-status',
      payload: { sessionId: 's', status: 'ready' },
    });
  });
  expect(useSessionStore.getState().sessionStatusById.s).toBe('error');
  expect(invoke).toHaveBeenCalledWith('acknowledge_session_events', {
    acknowledgements: [{ deliveryId: 8, error: expect.stringContaining('cache') }],
    frontendCacheBytes: 0,
  });
  await act(async () => {
    deliver({
      sessionId: 's', generation: 1, deliveryId: 9,
      name: 'session-channel-samples', payload: sampleBatches([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 999 }]),
    });
  });
  expect(useSessionStore.getState().channelSamplesBySession.s).toBeUndefined();
  expect(invoke).toHaveBeenCalledWith('acknowledge_session_events', {
    acknowledgements: [{ deliveryId: 9, error: expect.stringContaining('cache') }],
    frontendCacheBytes: 0,
  });
});
