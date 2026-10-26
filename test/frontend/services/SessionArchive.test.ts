import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';
import { defaultActuationConfig } from '@src/components/session/plot3d/actuation/config';
import { geometryFromParameters } from '@src/services/mavlink/hammer/actuators/geometry';
import { actuatorParameters } from '../fixtures/actuators';
import { getSessionAnalysis } from '@src/services/sessionAnalysis';
import { MIB } from '@src/models/bufferLimits';
import { isSessionArchiveConfig } from '@src/models/sessionSource';
import { archiveChunks } from '@src/services/archiveStream';
import {
  captureSessionArchive,
  openSessionArchivePath,
  writeSessionArchive,
} from '@src/services/SessionArchive';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  loadSessionArchive: vi.fn(),
  beginSessionArchiveWrite: vi.fn(),
  appendSessionArchiveWrite: vi.fn(),
  finishSessionArchiveWrite: vi.fn(),
  abortSessionArchiveWrite: vi.fn(),
}));
async function serialize(value: unknown) {
  const chunks: string[] = [];
  for await (const chunk of archiveChunks(value)) chunks.push(chunk);
  return chunks.join('');
}
vi.mock('@src/services/SessionBridge', () => bridge);

beforeEach(() => {
  for (const mock of Object.values(bridge)) mock.mockReset();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({
    id: 's',
    name: 'Flight',
    parser: { id: 'hlog' },
    transport: { kind: 'file', path: '/flight.hlog', readOnly: true },
  });
});

describe('session archive round trip', () => {
  it('captures the current linked cursor without a store write for every playback frame', () => {
    useSessionStore.getState().applyChannelSamples([0, 10000].map(timestampMs => ({ sessionId: 's', channelKey: 'x', timestampMs, value: 1 })));
    const analysis = getSessionAnalysis('s'); analysis.setLinked(true);
    const before = useSessionStore.getState();
    analysis.seek(5.125, false);
    const archive = captureSessionArchive('s');
    expect(archive.data.plotUi.analysis?.timeSeconds).toBe(5.125);
    expect(useSessionStore.getState()).toBe(before);
  });
  it('restores shared time, measured intervals and formulas without persisting computed sample copies', async () => {
    const analysis = { linked: true, timeSeconds: 5.25, speed: 2, followLive: true, interval: { min: 4, max: 6 } };
    const definition = { id: 'error', name: 'Error', unit: 'm', expression: 'A - B', interpolation: 'linear' as const,
      inputs: [{ alias: 'A', channelKey: 'position' }, { alias: 'B', channelKey: 'target' }] };
    useSessionStore.getState().updatePlotUi('s', ui => ({ ...ui, analysis, derivedChannels: [definition],
      charts: [{ ...defaultConfig(true), selectedChannelKeys: ['$derived/error'], measurementRange: { min: 4, max: 6 } }] }));
    const archive = captureSessionArchive('s');
    expect(archive.data.channelSamples['$derived/error']).toBeUndefined();
    bridge.loadSessionArchive.mockResolvedValue({ path: '/analysis.ugs', archiveJson: await serialize(archive) });
    const opened = await openSessionArchivePath('/analysis.ugs');
    const ui = useSessionStore.getState().plotUiBySession[opened.sessionId];
    expect(ui.analysis).toEqual({ ...analysis, followLive: false });
    expect(ui.derivedChannels).toEqual([definition]);
    expect(ui.charts[0].measurementRange).toEqual({ min: 4, max: 6 });
  });
  it('restores 3D references, cursor and camera, with live following disabled for the file snapshot', async () => {
    const chart = { ...defaultConfig(false), dimension: '3d' as const, spatial: { ...defaultSpatialConfig(true),
      position: { messageName: 'position', x: 'x', y: 'y', z: 'z', frame: 'ned' as const, unit: 'm' as const },
      attitude: { messageName: 'attitude', kind: 'quaternion' as const, w: 'w', x: 'qx', y: 'qy', z: 'qz',
        frame: 'ned' as const, bodyFrame: 'frd' as const, direction: 'body-to-world' as const },
      timeSeconds: 42.125, speed: 2, camera: { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] },
      desired: {
        position: { messageName: 'sp', x: 'sx', y: 'sy', z: 'sz', frame: 'ned' as const, unit: 'm' as const,
          clock: 'stamp', validity: { kind: 'mavlink-position' as const, mask: 'mask', frame: 'frame' } },
        attitude: { messageName: 'att_sp', kind: 'euler' as const, roll: 'roll_sp', pitch: 'pitch_sp', yaw: 'yaw_sp', unit: 'rad' as const,
          frame: 'ned' as const, bodyFrame: 'frd' as const, direction: 'body-to-world' as const },
      },
      actuation: { ...defaultActuationConfig(), model: 'actuator' as const,
        servos: { enabled: true, messageName: 'servo', clock: '', count: '', fields: ['a', 'b', 'c'], unit: 'rad' as const },
        geometry: { geometry: geometryFromParameters(actuatorParameters()), label: 'Flight configuration', capturedAt: '2026-10-25T00:00:00Z', metadataHash: null } },
    } };
    useSessionStore.getState().updatePlotUi('s', ui => ({ ...ui, charts: [chart] }));
    const archive = captureSessionArchive('s');
    bridge.loadSessionArchive.mockResolvedValue({ path: '/spatial.ugs', archiveJson: await serialize(archive) });
    const opened = await openSessionArchivePath('/spatial.ugs');
    const restored = useSessionStore.getState().plotUiBySession[opened.sessionId].charts[0];
    expect(restored.dimension).toBe('3d');
    expect(restored.spatial).toEqual({ ...chart.spatial, followLive: false });
    expect(restored.paused).toBe(true);
  });

  it('rejects an invalid 3D camera before mutating session state', async () => {
    const archive = captureSessionArchive('s');
    const invalid = { ...archive, data: { ...archive.data, plotUi: { ...archive.data.plotUi, charts: [{
      ...defaultConfig(true), dimension: '3d', spatial: { ...defaultSpatialConfig(false), camera: { position: [1, 2], target: [0, 0, 0] } },
    }] } } };
    bridge.loadSessionArchive.mockResolvedValue({ path: '/broken.ugs', archiveJson: await serialize(invalid) });
    const state = useSessionStore.getState();
    await expect(openSessionArchivePath('/broken.ugs')).rejects.toThrow('expected three coordinates');
    expect(useSessionStore.getState()).toBe(state);
  });
  it.each([undefined, 'quadrotor', 'future-model'])('preserves a default model ID through UGS, including old and newer workspaces (%s)', async defaultModelId => {
    const actuation = { ...defaultActuationConfig(), defaultModelId };
    useSessionStore.getState().updatePlotUi('s', ui => ({ ...ui, charts: [{ ...defaultConfig(true), dimension: '3d',
      spatial: { ...defaultSpatialConfig(false), actuation } }] }));
    const archive = captureSessionArchive('s');
    bridge.loadSessionArchive.mockResolvedValue({ path: '/model.ugs', archiveJson: await serialize(archive) });
    const opened = await openSessionArchivePath('/model.ugs');
    const restored = useSessionStore.getState().plotUiBySession[opened.sessionId].charts[0].spatial?.actuation;
    expect(restored?.defaultModelId).toBe(defaultModelId);
    expect(restored?.model).toBe('generic');
  });
  it('saves exact arrays and restores immutable buffers with new session identity', async () => {
    const samples = Array.from({ length: 2500 }, (_, i) => ({ sessionId: 's', channelKey: 'altitude', timestampMs: i / 10, value: i }));
    useSessionStore.getState().applyChannelSamples(samples);
    const archive = captureSessionArchive('s');
    expect(archive.data.channelSamples.altitude.toArray()).toEqual(samples);
    bridge.loadSessionArchive.mockResolvedValue({ path: '/flight.ugs', archiveJson: await serialize(archive) });
    const opened = await openSessionArchivePath('/flight.ugs');
    const state = useSessionStore.getState();
    const restored = state.channelSamplesBySession[opened.sessionId].altitude;
    expect(restored).toBeInstanceOf(ChannelSampleBuffer);
    expect(restored.toArray()).toEqual(samples.map(sample => ({ ...sample, sessionId: opened.sessionId })));
    expect(isSessionArchiveConfig(state.sessionsById[opened.sessionId])).toBe(true);
    expect(state.sessionStatusById[opened.sessionId]).toBe('ready');
  });

  it('rejects malformed sample collections before adding a partial session', async () => {
    const archive = captureSessionArchive('s');
    const invalid = { ...archive, data: { ...archive.data, channelSamples: { broken: 'not samples' } } };
    bridge.loadSessionArchive.mockResolvedValue({ path: '/broken.ugs', archiveJson: JSON.stringify(invalid) });
    await expect(openSessionArchivePath('/broken.ugs')).rejects.toThrow('Invalid archive data.channelSamples');
    expect(Object.keys(useSessionStore.getState().sessionsById)).toEqual(['s']);
  });

  it('round trips all cache settings and does not mutate the store on a budget rejection', async () => {
    const store = useSessionStore.getState();
    store.replaceSession({
      ...store.sessionsById.s, limits: {
        rawFrames: 300, logs: 25, decodedMessages: 40,
      }
    });
    store.applyChannelSamples(Array.from({ length: 10000 }, (_, i) => ({ sessionId: 's', channelKey: 'v', timestampMs: i, value: i })));
    const archive = captureSessionArchive('s');
    bridge.loadSessionArchive.mockResolvedValue({ path: '/limits.ugs', archiveJson: await serialize(archive) });
    const opened = await openSessionArchivePath('/limits.ugs');
    expect(useSessionStore.getState().sessionsById[opened.sessionId].limits).toEqual(archive.session.config.limits);
    useSessionStore.getState().removeSessionDef(opened.sessionId);
    // Enough space for the existing file, but not for another whole-file cache.
    useSessionStore.setState({ cacheBudgetBytes: useSessionStore.getState().cacheEstimatedBytes + 1024 });
    const before = useSessionStore.getState();
    await expect(openSessionArchivePath('/limits.ugs')).rejects.toThrow('cache');
    expect(useSessionStore.getState()).toBe(before);
  });
});

it('opens older archives without applying their obsolete sample count setting', async () => {
  const store = useSessionStore.getState();
  store.applyChannelSamples(Array.from({ length: 2500 }, (_, i) => ({ sessionId: 's', channelKey: 'v', timestampMs: i, value: i })));
  const archive = captureSessionArchive('s');
  const legacy = {
    ...archive,
    limits: { ...archive.limits, numericSamplesPerChannel: 100 },
    session: {
      ...archive.session,
      config: {
        ...archive.session.config,
        limits: { ...archive.session.config.limits, numericSamplesPerChannel: 100, memoryBytes: 128 * MIB },
      },
    },
  };
  bridge.loadSessionArchive.mockResolvedValue({ path: '/legacy.ugs', archiveJson: await serialize(legacy) });
  const opened = await openSessionArchivePath('/legacy.ugs');
  expect(useSessionStore.getState().channelSamplesBySession[opened.sessionId].v.length).toBe(2500);
  const saved = captureSessionArchive(opened.sessionId);
  expect(saved.limits).not.toHaveProperty('numericSamplesPerChannel');
  expect(saved.session.config.limits).not.toHaveProperty('numericSamplesPerChannel');
  expect(saved.session.config.limits).not.toHaveProperty('memoryBytes');
});

it.each([
  ['decoded fields', (archive: Record<string, unknown>) => { archive.decodedGroups = { bad: { lastMessage: null } }; }],
  ['chart range', (archive: Record<string, unknown>) => { archive.plotUi = { charts: [{ id: 'bad', selectedChannelKeys: 'altitude' }] }; }],
  ['peer progress', (archive: Record<string, unknown>) => { archive.remoteLogs = { catalog: [], downloadsByPeer: { a: { missingRanges: 'bad' } } }; }],
  ['raw frames', (archive: Record<string, unknown>) => { archive.rawFrames = [{ direction: 'garbage' }]; }],
  ['sample identity', (archive: Record<string, unknown>) => { archive.channelSamples = { altitude: [{ sessionId: 's', channelKey: 'other', value: 3, timestampMs: 1 }] }; }],
])('rejects invalid %s before changing the store', async (_name, corrupt) => {
  const archive = captureSessionArchive('s');
  corrupt(archive.data);
  bridge.loadSessionArchive.mockResolvedValue({ path: '/broken.ugs', archiveJson: await serialize(archive) });
  const state = useSessionStore.getState();
  await expect(openSessionArchivePath('/broken.ugs')).rejects.toThrow('Invalid archive');
  expect(useSessionStore.getState()).toBe(state);
});

it('aborts a failed write instead of finalizing a partial archive', async () => {
  bridge.beginSessionArchiveWrite.mockResolvedValue(5);
  bridge.appendSessionArchiveWrite.mockRejectedValue(new Error('disk full'));
  bridge.abortSessionArchiveWrite.mockResolvedValue(undefined);
  await expect(writeSessionArchive('s', { path: '/flight.ugs' })).rejects.toThrow('disk full');
  expect(bridge.abortSessionArchiveWrite).toHaveBeenCalledWith(5);
  expect(bridge.finishSessionArchiveWrite).not.toHaveBeenCalled();
});

it('queues archive work before capturing snapshots and proceeds after a failed job', async () => {
  let failFirst!: (error: Error) => void;
  let started!: () => void;
  const firstStarted = new Promise<void>(resolve => { started = resolve; });
  bridge.beginSessionArchiveWrite
    .mockImplementationOnce(() => { started(); return new Promise((_resolve, reject) => { failFirst = reject; }); })
    .mockResolvedValue(2);
  const chunks: string[] = [];
  bridge.appendSessionArchiveWrite.mockImplementation((_id, chunk: string) => { chunks.push(chunk); return Promise.resolve(); });
  bridge.finishSessionArchiveWrite.mockResolvedValue({ path: '/second.ugs' });
  const first = writeSessionArchive('s', { path: '/first.ugs' });
  const firstResult = expect(first).rejects.toThrow('cannot start');
  const second = writeSessionArchive('s', { path: '/second.ugs' });
  await firstStarted;
  expect(bridge.beginSessionArchiveWrite).toHaveBeenCalledTimes(1);
  useSessionStore.getState().applyChannelSamples([{ sessionId: 's', channelKey: 'v', timestampMs: 1, value: 7 }]);
  failFirst(new Error('cannot start'));
  await firstResult;
  await second;
  expect(JSON.parse(chunks.join('')).data.channelSamples.v[0].value).toBe(7);
  expect(bridge.beginSessionArchiveWrite).toHaveBeenCalledTimes(2);
});
