import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DerivedEngine } from '@src/components/session/analysis/derivedEngine';
import type { AnalysisRequest } from '@src/components/session/analysis/analysis.worker';
import { SpatialPlayback } from '@src/components/session/plot3d/SpatialPlayback';
import type { ChannelSample, DecodedMessage, RawFrameEvent, SessionConfig } from '@src/models/session';
import { getTaskStatus } from '@src/services/automation/jobs';
import { executeTool, revokeClientTasks, toolDefinitions } from '@src/services/automation/runtime';
import { AUTOMATION_SCOPES, type AutomationNavigation, type AutomationScope } from '@src/services/automation/types';
import { connectSession, updateSession } from '@src/services/sessionActions';
import { registerSpatialPlayback } from '@src/services/spatialPlayback';
import { settleConfirmation, useConfirmDialogStore } from '@src/store/useConfirmDialogStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { parserDescriptors } from '../../fixtures/sessionContracts.generated';
import { sampleBatches } from '../../fixtures/channelSamples';
import guide from '../../../../md/mcp-guide.md?raw';

const desktop = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: desktop.invoke,
}));

const clientId = 'application-client';
const clientName = 'Application test';
const scopes: AutomationScope[] = ['workspace', 'data', 'connection', 'device_read'];
const target = { sessionId: 'flight', generation: 4 };
const config: SessionConfig = { id: target.sessionId, name: 'Flight', parser: { id: 'mavlink' },
  transport: { kind: 'tcp-client', host: 'localhost', port: 14550 } };
const navigation: AutomationNavigation = { selectSection: vi.fn(), selectTool: vi.fn(), openSettings: vi.fn() };
let grantedScopes = scopes;

function run(name: string, args: Record<string, unknown> = {}) {
  return executeTool({ id: `${name}-call`, name, arguments: args, clientId, clientName }, navigation, new AbortController().signal);
}

async function start(name: string, args: Record<string, unknown>): Promise<string> {
  const result = await run(name, args);
  if (!result || typeof result !== 'object' || !('taskId' in result) || typeof result.taskId !== 'string') throw new Error('Expected a job');
  return result.taskId;
}

function armFlightSession(transport = config.transport, parser = config.parser) {
  useSessionStore.getState().addSession({ ...config, transport, parser });
  useSessionStore.setState({ sessionGenerationById: { [target.sessionId]: target.generation } });
}

const raw = (index: number, peerId: string, textPreview: string | null = 'sample'): RawFrameEvent => ({
  sessionId: target.sessionId, frameId: String(index), peerId, direction: 'rx', timestampMs: 1000 + index,
  sizeBytes: textPreview?.length ?? 0, hexPreview: 'AA', textPreview, truncated: false,
});

const sample = (timestampMs: number, value: number, channelKey = 'pose.x'): ChannelSample => ({
  sessionId: target.sessionId, peerId: 'sim', channelKey, timestampMs, value,
});

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().setParserDescriptors(parserDescriptors);
  grantedScopes = scopes;
  desktop.invoke.mockReset().mockImplementation((command: string) => {
    if (command === 'mcp_status') return Promise.resolve({ endpoint: 'http://127.0.0.1:40200',
      clients: [{ id: clientId, name: clientName, scopes: grantedScopes }] });
    throw new Error(`Unexpected native command ${command}`);
  });
});

afterEach(() => {
  settleConfirmation(false);
  revokeClientTasks(clientId);
  vi.unstubAllGlobals();
});

describe('MCP application tools', () => {
  it('validates nested transport arguments before creating a profile', async () => {
    await expect(run('session_create', { name: 'UDP', parserId: 'raw', transport: {
      kind: 'udp', localHost: '127.0.0.1', localPort: 14550, remoteHost: 'localhost',
    } })).rejects.toThrow('Invalid tool arguments');
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(desktop.invoke).not.toHaveBeenCalled();
  });

  it('connects an authorized profile without a dialog and waits for its new generation', async () => {
    armFlightSession();
    const native = desktop.invoke.getMockImplementation();
    desktop.invoke.mockImplementation((command: string, args: unknown) => {
      if (command !== 'connect_session') return native?.(command, args);
      useSessionStore.setState({ sessionGenerationById: { [target.sessionId]: target.generation + 1 } });
      useSessionStore.getState().applySessionStatus({ sessionId: target.sessionId, status: 'connected' });
      return Promise.resolve();
    });
    const id = await start('session_connect', target);
    await vi.waitFor(() => expect(getTaskStatus(clientId, id)).toMatchObject({
      state: 'succeeded', result: { status: 'connected', generation: target.generation + 1 },
    }));
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(desktop.invoke).toHaveBeenCalledWith('connect_session', { sessionId: target.sessionId });
  });

  it('blocks connections while the native profile edit is still in flight', async () => {
    armFlightSession();
    let finishEdit: () => void;
    const native = desktop.invoke.getMockImplementation();
    desktop.invoke.mockImplementation((command: string, args: unknown) => command === 'update_session'
      ? new Promise<void>(resolve => { finishEdit = resolve; }) : native?.(command, args));
    const edited = updateSession({ ...config, name: 'New endpoint' });
    await expect(connectSession(target.sessionId)).rejects.toThrow('updating its connection profile');
    finishEdit!();
    await edited;
    expect(useSessionStore.getState().sessionsById[target.sessionId].name).toBe('New endpoint');
  });

  it('restores a passive view when workspace-only navigation selects a remembered shell tab', async () => {
    armFlightSession();
    useSessionStore.getState().openSessionDynamicPanel(target.sessionId, 'mavlink-shell');
    grantedScopes = ['workspace'];
    await expect(run('workspace_select', { section: 'live', ...target })).resolves.toEqual({ section: 'live', sessionId: target.sessionId });
    expect(useSessionStore.getState().activePanelBySession[target.sessionId]).toBe('protocol');
    await expect(run('workspace_select_vehicle_panel', { ...target, panelId: 'mavlink-sdlogs' })).rejects.toThrow('MCP client access ended');
  });

  it('pages bounded raw data using retained offsets and applies explicit peer filtering', async () => {
    armFlightSession();
    const frames = Array.from({ length: 103 }, (_, index) => raw(index, index < 3 ? 'other' : 'sim', '\u0000'.repeat(4096)));
    useSessionStore.getState().applyRawFrames(frames);
    const result = await run('raw_frames', { ...target, peerId: 'sim', payload: 'text', payloadCharacters: 4096, limit: 100 });
    expect(result).toMatchObject({ retainedCount: 103, timestampBasis: 'unix', nextOffset: expect.any(Number),
      items: expect.arrayContaining([expect.objectContaining({ index: 3, peerId: 'sim', payloadTruncated: false })]) });
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThan(256 * 1024);
    await expect(run('raw_frames', { ...target, peerId: 'other', offset: 2, limit: 1 })).resolves.toMatchObject({
      items: [{ index: 2, peerId: 'other', payload: null }], nextOffset: 3,
    });
    await expect(run('raw_frames', { ...target, generation: 5 })).rejects.toThrow('generation changed');
  });

  it('keeps duplicate sample timestamps and source units and checks 3D bindings against the plot catalog', async () => {
    armFlightSession({ kind: 'file', path: '/approved/data.hlg', readOnly: true }, { id: 'hlg' });
    const state = useSessionStore.getState();
    state.applyChannelDescriptors(['x', 'y', 'z'].map(axis => ({ sessionId: target.sessionId, peerId: 'sim', unit: 'm',
      channelKey: `pose.${axis}`, displayName: `Pose ${axis}`, sourceFieldKey: axis, sourceMessageName: 'pose' })));
    state.applyChannelSamples(sampleBatches([sample(1000, 1), sample(1000, 2), sample(1300, 3)]));
    await expect(run('channel_samples', { ...target, peerId: 'sim', channelKey: 'pose.x', fromMs: 1000, toMs: 1000 })).resolves.toMatchObject({
      timestampBasis: 'source', timestampUnit: 'ms', unit: 'm', items: [{ timestampMs: 1000, value: 1 }, { timestampMs: 1000, value: 2 }], nextOffset: null,
    });
    await expect(run('channel_samples', { ...target, peerId: 'other', channelKey: 'pose.x' })).rejects.toThrow('unavailable from this source');
    const chart = await run('plot_chart_upsert', { ...target, dimension: '3d', title: 'Trajectory' });
    expect(chart).toMatchObject({ dimension: '3d', chartId: expect.any(String) });
    const chartId = useSessionStore.getState().plotUiBySession[target.sessionId].charts[0].id;
    const position = { messageName: 'pose', x: 'pose.x', y: 'pose.y', z: 'pose.z', frame: 'ned', unit: 'm' };
    await expect(run('plot_spatial_config', { ...target, chartId, position: { ...position, z: 'different.z' } })).rejects.toThrow('fields must belong');
    await run('plot_spatial_config', { ...target, chartId, position, timeSeconds: 1.2 });
    await expect(run('plot_get', target)).resolves.toMatchObject({ timelineMode: 'source-relative', items: [
      { id: chartId, title: 'Trajectory', spatial: { position, timeSeconds: 1.2, followLive: false } },
    ] });
  });

  it('clears only the selected Console direction and peer, and reads link health and long retained payloads', async () => {
    armFlightSession();
    const state = useSessionStore.getState();
    const now = Date.now();
    state.applyRawFrames([
      { ...raw(1, 'sim', 'abcdef'), sizeBytes: 25, timestampMs: now },
      { ...raw(2, 'sim', 'uvwxyz'), direction: 'tx', timestampMs: now },
      { ...raw(3, 'other'), timestampMs: now },
    ]);
    await expect(run('raw_frames', { ...target, peerId: 'sim', direction: 'rx', payload: 'text', payloadCharacters: 2, payloadOffset: 2 }))
      .resolves.toMatchObject({ items: [{ payload: 'cd', nextPayloadOffset: 4 }] });
    await expect(run('session_link_health', { ...target, peerId: 'sim', includeOverview: true })).resolves.toMatchObject({
      bytesPerSecond: 5, packetsPerSecond: 0.2, latestRxMs: now, overview: { armed: null },
    });
    await expect(run('session_raw_retention', { ...target, maxFrames: 200 })).resolves.toMatchObject({ maxFrames: 200 });
    await expect(run('session_buffer_clear', { ...target, peerId: 'sim', buffer: 'rx' })).resolves.toMatchObject({ cleared: true });
    await expect(run('raw_frames', target)).resolves.toMatchObject({ items: [
      { direction: 'tx', peerId: 'sim' }, { direction: 'rx', peerId: 'other' },
    ] });
  });

  it('pages evaluated samples through the same analysis engine as the plot', async () => {
    class WorkerMock {
      onmessage: ((event: { data: unknown; }) => void) | null = null;
      engine = new DerivedEngine();
      terminate() {}
      postMessage(request: Extract<AnalysisRequest, { kind: 'derive'; }>) {
        queueMicrotask(() => this.onmessage?.({ data: { id: request.id, results: this.engine.run(request.definitions, request.patches) } }));
      }
    }
    vi.stubGlobal('Worker', WorkerMock);
    armFlightSession({ kind: 'file', path: '/approved/data.hlg', readOnly: true }, { id: 'hlg' });
    const state = useSessionStore.getState();
    state.applyChannelSamples(sampleBatches([sample(1000, 1), sample(2000, 2), sample(3000, 3)]));
    await expect(run('plot_derived_upsert', { ...target, name: 'Double', unit: 'm', expression: 'A*2',
      inputs: [{ alias: 'A', channelKey: 'pose.x' }] })).resolves.toMatchObject({ channelKey: expect.stringContaining('$derived/') });
    const [definition] = useSessionStore.getState().plotUiBySession[target.sessionId].derivedChannels ?? [];
    const id = await start('channel_samples', { ...target, channelKey: `$derived/${definition.id}`, fromMs: 2000, peerId: 'sim', limit: 1 });
    await vi.waitFor(() => expect(getTaskStatus(clientId, id)).toMatchObject({ state: 'succeeded', result: {
      unit: 'm', items: [{ timestampMs: 2000, value: 4 }], nextOffset: 2,
    } }));
  });

  it('plays and pauses the mounted 3D timeline for the requested chart', async () => {
    armFlightSession({ kind: 'file', path: '/approved/data.hlg', readOnly: true }, { id: 'hlg' });
    await run('plot_chart_upsert', { ...target, dimension: '3d' });
    const [chart] = useSessionStore.getState().plotUiBySession[target.sessionId].charts;
    const spatial = chart.spatial;
    if (!spatial) throw new Error('Missing 3D chart settings.');
    const playback = new SpatialPlayback({ now: () => 0, request: () => 1, cancel: vi.fn() });
    playback.sync('test', { min: 1, max: 4 }, spatial, false);
    const unregister = registerSpatialPlayback(target.sessionId, target.generation, chart.id, spatial, playback);
    try {
      const scope = { ...target, chartId: chart.id };
      await expect(run('plot_spatial_config', { ...scope, playback: 'play' })).resolves.toMatchObject({ playback: { playing: true } });
      await expect(run('plot_spatial_config', { ...scope, playback: 'pause' })).resolves.toMatchObject({ playback: { playing: false } });
    } finally {
      unregister();
      playback.dispose();
    }
  });

  it('preserves the exact timestamp when querying a native record whose clock exceeds a JavaScript safe integer', async () => {
    armFlightSession({ kind: 'file', path: '/approved/data.hlg', readOnly: true }, { id: 'hlg' });
    const state = useSessionStore.getState();
    state.applySessionStatus({ sessionId: target.sessionId, status: 'ready', message: 'complete' });
    const message: DecodedMessage = { sessionId: target.sessionId, messageKey: 'hlg.pose', messageName: 'hlg.pose',
      timestampMs: 9007199254740, fields: [{ kind: 'number', key: 'pose.x', unit: 'm', value: 7 }] };
    state.applyDecodedMessages([message]);
    const native = desktop.invoke.getMockImplementation();
    desktop.invoke.mockImplementation((command: string, args: unknown) => {
      if (command === 'query_session_message') return Promise.resolve({ message, recordIndex: 0, recordCount: 1,
        timestampUs: 9007199254741000, firstTimestampUs: 9007199254741000, lastTimestampUs: 9007199254741000 });
      if (command === 'query_message_export_page') return Promise.resolve({ records: [{ message, recordIndex: 0, timestampUs: '9007199254740999' }], recordCount: 1 });
      return native?.(command, args);
    });
    await expect(run('message_query', { ...target, messageKey: 'hlg.pose', recordIndex: 0 })).resolves.toMatchObject({
      recordIndex: 0, count: 1, timestampBasis: 'source', timestampUs: '9007199254740999',
      message: { fields: { items: [{ kind: 'number', unit: 'm', value: 7 }] } },
    });
    expect(desktop.invoke).toHaveBeenCalledWith('query_session_message', { request: { ...target, messageKey: 'hlg.pose', recordIndex: 0 } });
  });

  it('exports the explicit peer using the existing message write transaction', async () => {
    armFlightSession();
    const messages: DecodedMessage[] = ['sim', 'other'].map(peerId => ({ sessionId: target.sessionId, peerId,
      messageKey: `data/${peerId}`, messageName: 'data', timestampMs: 10, fields: [{ kind: 'number', key: 'x', value: 2 }] }));
    useSessionStore.getState().applyDecodedMessages(messages);
    const native = desktop.invoke.getMockImplementation();
    const chunks: string[] = [];
    desktop.invoke.mockImplementation((command: string, args: { chunk?: string }) => {
      if (command === 'mcp_resolve_path') return Promise.resolve('/approved/output.jsonl');
      if (command === 'inspect_document_path') return Promise.resolve({ exists: false, isFile: false });
      if (command === 'begin_message_export') return Promise.resolve(1);
      if (command === 'append_document_write' && args.chunk) { chunks.push(args.chunk); return Promise.resolve(); }
      if (command === 'finish_document_write') return Promise.resolve({ path: '/approved/output.jsonl' });
      return native?.(command, args);
    });
    const id = await start('message_export', { ...target, path: '/approved/output.jsonl', format: 'jsonl', peerId: 'sim' });
    await vi.waitFor(() => expect(getTaskStatus(clientId, id)).toMatchObject({ state: 'succeeded', result: { written: 1, source: 'history' } }));
    expect(JSON.parse(chunks.join(''))).toMatchObject({ peerId: 'sim', messageKey: 'data/sim' });
  });

  it('rejects unresolvable paths and writes an output without a dialog', async () => {
    armFlightSession();
    const native = desktop.invoke.getMockImplementation();
    let finishBegin: (id: number) => void;
    const begin = new Promise<number>(resolve => { finishBegin = resolve; });
    desktop.invoke.mockImplementation((command: string, args: { path?: string }) => {
      if (command === 'mcp_resolve_path') return args.path?.startsWith('/approved/')
        ? Promise.resolve(args.path) : Promise.reject(new Error('The file does not exist.'));
      if (command === 'begin_session_archive_write') return begin;
      if (command === 'append_document_write') return Promise.resolve();
      if (command === 'finish_document_write') return Promise.resolve({ path: '/approved/existing.ugs', bytesWritten: 1 });
      return native?.(command, args);
    });
    const openId = await start('document_open', { path: '/missing/flight.hlg' });
    await vi.waitFor(() => expect(getTaskStatus(clientId, openId)).toMatchObject({ state: 'failed', error: 'The file does not exist.' }));
    expect(desktop.invoke).not.toHaveBeenCalledWith('inspect_document_path', expect.anything());
    const saveId = await start('document_save', { ...target, path: '/approved/existing.ugs' });
    await vi.waitFor(() => expect(desktop.invoke).toHaveBeenCalledWith('begin_session_archive_write', { path: '/approved/existing.ugs' }));
    expect(useConfirmDialogStore.getState().current).toBeNull();
    const concurrent = await start('document_save', { ...target, path: '/approved/existing.ugs' });
    await vi.waitFor(() => expect(getTaskStatus(clientId, concurrent)).toMatchObject({ state: 'failed', error: expect.stringContaining('already in use') }));
    finishBegin!(1);
    await vi.waitFor(() => expect(getTaskStatus(clientId, saveId)).toMatchObject({
      state: 'succeeded', result: { path: '/approved/existing.ugs' },
    }));
  });

  it('cancels an in-progress native document load and removes its session', async () => {
    const native = desktop.invoke.getMockImplementation();
    desktop.invoke.mockImplementation((command: string, args: unknown) => {
      if (command === 'mcp_resolve_path') return Promise.resolve('/approved/cancel.hlg');
      if (command === 'inspect_document_path') return Promise.resolve({ exists: true, isFile: true });
      if (['create_session', 'connect_session', 'disconnect_session', 'remove_session'].includes(command)) return Promise.resolve();
      return native?.(command, args);
    });
    const id = await start('document_open', { path: '/approved/cancel.hlg' });
    await vi.waitFor(() => expect(getTaskStatus(clientId, id)).toMatchObject({ state: 'running', progress: { phase: 'loading' } }));
    const sessionId = useSessionStore.getState().activeSessionId;
    expect(sessionId).toEqual(expect.any(String));
    await run('task_cancel', { taskId: id });
    await vi.waitFor(() => expect(getTaskStatus(clientId, id)).toMatchObject({ state: 'cancelled' }));
    expect(desktop.invoke).toHaveBeenCalledWith('disconnect_session', { sessionId });
    expect(desktop.invoke).toHaveBeenCalledWith('remove_session', { sessionId });
    expect(useSessionStore.getState().sessionOrder).toEqual([]);
  });

  it('unloads and reloads a source log without removing its workspace session', async () => {
    const path = '/approved/replay.hlg';
    armFlightSession({ kind: 'file', path, readOnly: true }, { id: 'hlg' });
    const state = useSessionStore.getState();
    state.applySessionStatus({ sessionId: target.sessionId, status: 'ready' });
    const native = desktop.invoke.getMockImplementation();
    desktop.invoke.mockImplementation((command: string, args: unknown) => {
      if (command === 'mcp_resolve_path') return Promise.resolve(path);
      if (command === 'connect_session') {
        useSessionStore.setState({ sessionGenerationById: { [target.sessionId]: target.generation + 1 } });
        state.applySessionStatus({ sessionId: target.sessionId, status: 'ready' });
        return Promise.resolve();
      }
      if (command === 'disconnect_session') return Promise.resolve();
      return native?.(command, args);
    });
    const unloaded = await start('document_set_loaded', { ...target, loaded: false });
    await vi.waitFor(() => expect(getTaskStatus(clientId, unloaded)).toMatchObject({ state: 'succeeded', result: { status: 'idle' } }));
    const loaded = await start('document_set_loaded', { ...target, loaded: true });
    await vi.waitFor(() => expect(getTaskStatus(clientId, loaded)).toMatchObject({ state: 'succeeded', result: {
      sessionId: target.sessionId, status: 'ready', generation: target.generation + 1,
    } }));
    expect(desktop.invoke).toHaveBeenCalledWith('mcp_resolve_path', { path, access: 'read' });
    expect(desktop.invoke).toHaveBeenCalledWith('connect_session', { sessionId: target.sessionId, documentPath: path });
    expect(desktop.invoke).not.toHaveBeenCalledWith('remove_session', expect.anything());
  });
});

describe('MCP tool catalog', () => {
  const tool = (name: string) => {
    const definition = toolDefinitions.find(item => item.name === name);
    if (!definition) throw new Error(`Missing tool ${name}`);
    return definition;
  };

  it('describes each tool effect with MCP annotations', () => {
    expect(new Set(toolDefinitions.map(item => item.name)).size).toBe(toolDefinitions.length);
    for (const definition of toolDefinitions) {
      expect(definition).not.toHaveProperty('run');
      expect(definition).not.toHaveProperty('effect');
      expect(definition.annotations.readOnlyHint || definition.annotations.destructiveHint !== undefined).toBe(true);
    }
    expect(tool('session_list').annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(tool('device_parameters').annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect(tool('plot_layout').annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(tool('device_firmware_update').annotations).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });
    expect(tool('lan_send_message').annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    expect(tool('task_cancel').annotations).toMatchObject({ destructiveHint: true, idempotentHint: true });
  });

  it('offers direct operator tools instead of staged drafts', () => {
    const names = toolDefinitions.map(item => item.name);
    expect(names).toEqual(expect.arrayContaining(['device_px4_shell_run', 'device_px4_shell_send', 'device_actuator_test_update', 'lan_browser_share']));
    expect(names.filter(name => name.endsWith('_prepare'))).toEqual([]);
  });
});

describe('MCP usage guide', () => {
  const native = ['guide', 'client_request_permissions', 'access_client_list', 'access_client_create',
    'access_client_update', 'access_client_revoke', 'access_request_decide'];

  it('names only tools that exist', () => {
    const names = new Set([...toolDefinitions.map(tool => tool.name), ...native]);
    const scopes = new Set<string>(AUTOMATION_SCOPES);
    const mentioned = [...guide.matchAll(/`([a-z]+(?:_[a-z0-9]+)+)`/g)].map(match => match[1]).filter(name => !scopes.has(name));
    expect(mentioned.length).toBeGreaterThan(40);
    expect(mentioned.filter(name => !names.has(name))).toEqual([]);
  });
});
