import type { ProtocolCommandRequest, SessionConfig, SessionPeerInfo } from '@src/models/session';
import { getTaskStatus } from '@src/services/automation/jobs';
import { executeTool, revokeClientTasks } from '@src/services/automation/runtime';
import type { AutomationNavigation, AutomationScope } from '@src/services/automation/types';
import type { FlashStatus } from '@src/services/TauriBridge';
import { useConfirmDialogStore } from '@src/store/useConfirmDialogStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actuatorDefinitions, actuatorParameters } from '../../fixtures/actuators';
import { cdcDevice, cdcSnapshot } from '../../fixtures/cdcFirmware';
import { radioHeartbeat } from '../../fixtures/radio';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: native.invoke,
}));

const clientId = 'device-execution-client';
const clientName = 'Device execution test';
const navigation: AutomationNavigation = { selectSection: vi.fn(), selectTool: vi.fn(), openSettings: vi.fn() };
const actuatorTarget = { sessionId: 'actuators', generation: 3, systemId: 2, componentId: 1 };
const defaultScopes: AutomationScope[] = ['device_read', 'device_maintenance'];
let scopes = defaultScopes;
let px4: FlashStatus | null;
let cdc = cdcSnapshot();

function run(name: string, args: Record<string, unknown>) {
  return executeTool({ name, arguments: args, id: crypto.randomUUID(), clientId, clientName }, navigation, new AbortController().signal);
}

async function start(name: string, args: Record<string, unknown>) {
  const started = await run(name, args);
  if (!started || typeof started !== 'object' || !('taskId' in started) || typeof started.taskId !== 'string') {
    throw new Error('Expected an automation task.');
  }
  return started.taskId;
}

function connect(config: SessionConfig, generation: number) {
  const store = useSessionStore.getState();
  store.addSession(config);
  useSessionStore.setState(state => ({ sessionGenerationById: { ...state.sessionGenerationById, [config.id]: generation } }));
  store.applySessionStatus({ sessionId: config.id, status: 'connected' });
  return store;
}

function loadActuators(armed = false, port = 'test') {
  const { sessionId, generation, systemId, componentId } = actuatorTarget;
  const store = connect({ id: sessionId, name: 'Hammer', transport: { kind: 'serial', port, baudRate: 115200 }, parser: { id: 'mavlink' } }, generation);
  const parameters = actuatorParameters();
  store.applyDecodedMessages([radioHeartbeat(sessionId, armed)]);
  store.applyMavlinkParams(parameters);
  store.applyParameterDefinitions([actuatorDefinitions()]);
  store.applyParameterActivity([{ sessionId, systemId, componentId, protocol: 'hammer', state: 'ready',
    received: parameters.length, total: parameters.length, timestampMs: Date.now() }]);
}

beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  scopes = defaultScopes;
  px4 = null;
  cdc = cdcSnapshot();
  native.invoke.mockReset().mockImplementation(async (command: string, args: { path: string; taskId: string; portName: string | null; sourcePort?: string; }) => {
    switch (command) {
      case 'mcp_status': return { endpoint: 'http://127.0.0.1:32123/mcp', clients: [{ id: clientId, name: clientName, scopes }] };
      case 'mcp_resolve_path': {
        if (!args.path.startsWith('/firmware/')) throw new Error('The file does not exist.');
        return args.path;
      }
      case 'send_session_protocol_command': return;
      case 'flash_bootloader_firmware': {
        px4 = { taskId: args.taskId, revision: 1, running: true, stage: 'programming', percent: 30, message: 'Programming', logs: [] };
        return;
      }
      case 'bootloader_flash_status': return px4;
      case 'cancel_bootloader_flash': {
        if (px4?.taskId === args.taskId) px4 = { ...px4, revision: px4.revision + 1, running: false, stage: 'cancelled' };
        return;
      }
      case 'start_cdc_firmware_task': {
        cdc = cdcSnapshot({ taskId: args.taskId, portName: args.portName, sourcePortName: args.sourcePort ?? null,
          revision: 1, running: true, stage: args.sourcePort ? 'waiting' : 'transferring' });
        return cdc;
      }
      case 'cdc_firmware_status': return cdc;
      default: throw new Error(`Unexpected native command ${command}`);
    }
  });
});

afterEach(() => revokeClientTasks(clientId));

describe('direct device tools', () => {
  it('sends terminal bytes to the named live peer and rejects a previous peer incarnation', async () => {
    const target = { sessionId: 'terminal', generation: 4 };
    const store = connect({ id: target.sessionId, name: 'Terminal', parser: { id: 'terminal' },
      transport: { kind: 'tcp-server', host: '127.0.0.1', port: 1234 } }, target.generation);
    const peer: SessionPeerInfo = { peerId: 'peer-a', peerAddr: '127.0.0.1:4321', connected: true, connectedAtMs: 42, rxBytes: 0, txBytes: 0 };
    store.applySessionPeers(target.sessionId, [peer]);
    const text = '\r\n';
    await expect(run('device_terminal_send', { ...target, text })).rejects.toThrow('explicit connected peer');
    await expect(run('device_terminal_send', { ...target, text, peerId: peer.peerId, peerConnectedAtMs: 41 })).rejects.toThrow('peer changed');
    const result = await run('device_terminal_send', { ...target, text, peerId: peer.peerId, peerConnectedAtMs: peer.connectedAtMs });
    expect(result).toEqual({ bytesWritten: 2 });
    expect(native.invoke.mock.calls.filter(([command]) => command === 'send_session_protocol_command')).toEqual([
      ['send_session_protocol_command', { request: { ...target, peerId: peer.peerId, commandId: 'terminal.write', payload: { bytes: [13, 10], peerConnectedAtMs: 42 } } }],
    ]);
  });

  it('tests only the selected outputs and reports the timed test acknowledgement', async () => {
    loadActuators();
    const taskId = await start('device_actuator_test_start', { ...actuatorTarget, durationMs: 25, servos: [{ index: 2, angleDegrees: 30 }] });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ state: 'succeeded', result: { state: 'acknowledged', durationMs: 25 } }));
    const requests = native.invoke.mock.calls.filter(([command]) => command === 'send_session_protocol_command').map(([, { request }]) => request);
    expect(requests).toEqual([
      expect.objectContaining({ commandId: 'mavlink.actuator-test.start', generation: 3, payload: expect.objectContaining({ testId: taskId, motorMask: 0, servoMask: 2, durationMs: 25 }) }),
      expect.objectContaining({ commandId: 'mavlink.actuator-test.verify', generation: 3, payload: expect.objectContaining({ testId: taskId }) }),
    ]);
    expect(requests[0].payload.servoAngle[1]).toBeCloseTo(Math.PI / 6);
    expect(useConfirmDialogStore.getState().current).toBeNull();
  });

  it('keeps a continuous test running, changes its targets and extends it until cancelled', async () => {
    loadActuators();
    const requests = () => native.invoke.mock.calls.filter(([command]) => command === 'send_session_protocol_command').map(([, { request }]) => request);
    const taskId = await start('device_actuator_test_start', { ...actuatorTarget, durationMs: 60_000, motors: [{ index: 1, percent: 5 }] });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ progress: { state: 'sending', durationMs: 60_000 } }));
    await expect(run('device_actuator_test_update', { ...actuatorTarget, taskId: 'other', durationMs: 1000 })).rejects.toThrow('taskId');
    await expect(run('device_actuator_test_update', { ...actuatorTarget, taskId, servos: [{ index: 2, angleDegrees: 30 }], durationMs: 120_000 }))
      .resolves.toMatchObject({ taskId, remainingMs: expect.any(Number) });
    const update = requests().find(request => request.commandId === 'mavlink.actuator-test.update');
    expect(update?.payload).toMatchObject({ testId: taskId, motorMask: 0, servoMask: 2, durationMs: 120_000 });
    expect(update?.payload.servoAngle[1]).toBeCloseTo(Math.PI / 6);
    expect(await run('device_actuator_test_status', actuatorTarget)).toMatchObject({
      tests: [{ taskId, servoMask: 2, remainingMs: expect.any(Number) }], panel: { visible: false },
    });
    await run('device_actuator_test_update', { ...actuatorTarget, taskId });
    expect(requests().filter(request => request.commandId === 'mavlink.actuator-test.update').at(-1)?.payload)
      .toMatchObject({ testId: taskId, servoMask: 2 });
    await run('task_cancel', { taskId });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId).state).toBe('cancelled'));
    expect(requests().at(-1)).toMatchObject({ commandId: 'mavlink.actuator-test.stop', payload: { testId: taskId } });
    expect(await run('device_actuator_test_status', actuatorTarget)).toMatchObject({ tests: [] });
  });

  it('blocks armed actuator tests and stops a cancelled disarmed test by ID', async () => {
    loadActuators(true);
    const args = { ...actuatorTarget, durationMs: 3000, motors: [{ index: 1, percent: 5 }] };
    const refused = await start('device_actuator_test_start', args);
    await vi.waitFor(() => expect(getTaskStatus(clientId, refused)).toMatchObject({ state: 'failed', error: expect.stringContaining('disarmed') }));
    expect(native.invoke).not.toHaveBeenCalledWith('send_session_protocol_command', expect.anything());

    useSessionStore.getState().applyDecodedMessages([radioHeartbeat(actuatorTarget.sessionId)]);
    const taskId = await start('device_actuator_test_start', args);
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ progress: { state: 'sending' } }));
    await run('task_cancel', { taskId });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId).state).toBe('cancelled'));
    expect(native.invoke).toHaveBeenCalledWith('send_session_protocol_command', { request: expect.objectContaining({
      commandId: 'mavlink.actuator-test.stop', payload: expect.objectContaining({ testId: taskId }),
    }) });
  });
});

describe('firmware update tools', () => {
  it('starts tracking the selected Hammer before reset and reports the actual CDC port in task status', async () => {
    loadActuators(false, 'COM69');
    const path = '/firmware/hammer.pkg';
    const taskId = await start('device_firmware_update', { family: 'cdc', target: actuatorTarget, path });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({
      progress: { stage: 'waiting', sourcePortName: 'COM69', portName: null },
    }));
    expect(native.invoke).toHaveBeenCalledWith('start_cdc_firmware_task', {
      action: 'update', portName: null, sourcePort: 'COM69', filePath: path, taskId,
    });
    cdc = cdcSnapshot({ taskId, revision: 2, running: false, stage: 'done', portName: 'COM72', sourcePortName: 'COM69',
      device: cdcDevice, committed: true, rebootConfirmed: true });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({
      state: 'succeeded', result: { portName: 'COM72', sourcePortName: 'COM69' },
    }));
  });

  it('supports inspecting from a running USB console and rejects multiple port selections', async () => {
    await expect(run('device_firmware_maintenance', { family: 'cdc', action: 'inspect', port: 'COM72', sourcePort: 'COM68' }))
      .rejects.toThrow('Select one CDC');
    const taskId = await start('device_firmware_maintenance', { family: 'cdc', action: 'inspect', sourcePort: 'COM68' });
    await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith('start_cdc_firmware_task', {
      action: 'inspect', portName: null, sourcePort: 'COM68', filePath: null, taskId,
    }));
    cdc = cdcSnapshot({ taskId, revision: 2, stage: 'ready', portName: 'COM72', sourcePortName: 'COM68',
      device: cdcDevice });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({
      state: 'succeeded', result: { portName: 'COM72', device: { targetId: 1919 } },
    }));
  });

  it('ties CDC reboot to the reported bootloader revision and requires its acknowledgement', async () => {
    const taskId = await start('device_firmware_maintenance', { family: 'cdc', action: 'reboot', port: 'COM12', revision: 7 });
    await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith('start_cdc_firmware_task', {
      action: 'reboot', portName: 'COM12', filePath: null, taskId, expectedRevision: 7,
    }));
    cdc = cdcSnapshot({ taskId, revision: 5, stage: 'warning', message: 'No reboot acknowledgement', rebootConfirmed: false });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({
      state: 'unconfirmed', result: { rebootConfirmed: false },
    }));
  });
  it('starts a PX4 update for the authorized image and board, then cancels only that task', async () => {
    const path = '/firmware/px4.bin';
    const taskId = await start('device_firmware_update', { family: 'px4', port: 'COM7', boardId: 9, path });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ cancellable: true, progress: { stage: 'programming' } }));
    expect(native.invoke).toHaveBeenCalledWith('mcp_resolve_path', { path, access: 'read' });
    expect(native.invoke).toHaveBeenCalledWith('flash_bootloader_firmware', { portName: 'COM7', filePath: path, expectedBoardId: 9, taskId });
    expect(navigation.selectTool).not.toHaveBeenCalled();
    await run('task_cancel', { taskId });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId).state).toBe('cancelled'));
    expect(native.invoke).toHaveBeenCalledWith('cancel_bootloader_flash', { taskId });
  });

  it('reports a verified CDC commit with a missing reboot acknowledgement', async () => {
    const path = '/firmware/hammer.pkg';
    const taskId = await start('device_firmware_update', { family: 'cdc', port: 'COM12', path });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ progress: { stage: 'transferring' } }));
    expect(native.invoke).toHaveBeenCalledWith('start_cdc_firmware_task', { action: 'update', portName: 'COM12', filePath: path, taskId });
    cdc = { ...cdc, running: false, revision: 2, stage: 'committed', committed: true, rebootConfirmed: false };
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ state: 'partial', result: { committed: true, rebootConfirmed: false } }));
    expect(useConfirmDialogStore.getState().current).toBeNull();
  });

  it('rejects missing maintenance permission and files that cannot be resolved', async () => {
    const args = { family: 'cdc', port: 'COM12', path: '/missing/hammer.pkg' };
    scopes = ['device_read'];
    await expect(run('device_firmware_update', args)).rejects.toThrow('MCP client access ended');
    scopes = defaultScopes;
    await expect(run('device_firmware_update', args)).rejects.toThrow('does not exist');
    expect(native.invoke).not.toHaveBeenCalledWith('start_cdc_firmware_task', expect.anything());
  });
});

describe('Console and PX4 diagnostics', () => {
  it('writes Hex and a line ending to exactly one live Console peer', async () => {
    const target = { sessionId: 'console', generation: 4 };
    const store = connect({ id: target.sessionId, name: 'Console', parser: { id: 'raw' },
      transport: { kind: 'tcp-server', host: '127.0.0.1', port: 1234 } }, target.generation);
    const peer = { peerId: 'peer-a', peerAddr: '127.0.0.1:4321', connected: true, connectedAtMs: 42, rxBytes: 0, txBytes: 0 };
    store.applySessionPeers(target.sessionId, [peer, { ...peer, peerId: 'peer-b' }]);
    const payload = { mode: 'hex', payload: 'aa 0F', ending: 'crlf' };
    await expect(run('device_raw_transmission_send', { ...target, ...payload })).rejects.toThrow('explicit connected peer');
    await expect(run('device_raw_transmission_send', { ...target, ...payload, peerId: peer.peerId, peerConnectedAtMs: 41 })).rejects.toThrow('peer changed');
    await expect(run('device_raw_transmission_send', { ...target, ...payload, peerId: peer.peerId, peerConnectedAtMs: 42 }))
      .resolves.toEqual({ sentCount: 1, bytesWritten: 4 });
    expect(native.invoke.mock.calls.filter(([command]) => command === 'send_session_protocol_command')).toEqual([
      ['send_session_protocol_command', { request: { ...target, peerId: peer.peerId, commandId: 'console.write',
        payload: { bytes: [170, 15, 13, 10], peerConnectedAtMs: 42 } } }],
    ]);
  });

  it('stops only the active repeat and waits for its stopped result', async () => {
    const { sessionId, generation } = { sessionId: 'console', generation: 4 };
    const store = connect({ id: sessionId, name: 'Console', parser: { id: 'line-csv' },
      transport: { kind: 'serial', port: 'test', baudRate: 115200 } }, generation);
    const previous = native.invoke.getMockImplementation();
    let runId = 0;
    native.invoke.mockImplementation(async (command: string, args: { request: ProtocolCommandRequest; }) => {
      if (command !== 'send_session_protocol_command') return previous?.(command, args);
      const request = args.request;
      if (request.commandId === 'console.repeat.start') {
        const id = request.payload?.runId;
        if (typeof id !== 'number') throw new Error('Missing repeat ID.');
        runId = id;
        store.applySessionRepeatSend({ sessionId, runId, status: 'progress', sentCount: 1, totalCount: 3 });
      } else if (request.commandId === 'console.repeat.stop' && request.payload?.runId === runId) {
        store.applySessionRepeatSend({ sessionId, runId, status: 'stopped', sentCount: 1, totalCount: 3 });
      }
    });
    const taskId = await start('device_raw_transmission_send', { sessionId, generation, mode: 'text', payload: '1,2', ending: 'lf', repeatCount: 3 });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ cancellable: true, progress: { status: 'progress' } }));
    await expect(run('device_raw_transmission_stop', { sessionId, generation, runId: runId - 1 })).rejects.toThrow('no longer running');
    await run('task_cancel', { taskId });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ state: 'cancelled', result: {
      sessionId, runId, status: 'stopped', sentCount: 1, totalCount: 3,
    } }));
    expect(native.invoke).toHaveBeenLastCalledWith('send_session_protocol_command', { request: {
      sessionId, generation, commandId: 'console.repeat.stop', payload: { runId },
    } });
  });

  it('repeats without a count until stopped and reports the stop as its result', async () => {
    const { sessionId, generation } = { sessionId: 'console', generation: 4 };
    const store = connect({ id: sessionId, name: 'Console', parser: { id: 'raw' },
      transport: { kind: 'serial', port: 'test', baudRate: 115200 } }, generation);
    const previous = native.invoke.getMockImplementation();
    let runId = 0;
    native.invoke.mockImplementation(async (command: string, args: { request: ProtocolCommandRequest; }) => {
      if (command !== 'send_session_protocol_command') return previous?.(command, args);
      const request = args.request;
      if (request.commandId === 'console.repeat.start') {
        runId = Number(request.payload?.runId);
        store.applySessionRepeatSend({ sessionId, runId, status: 'progress', sentCount: 5 });
      } else if (request.commandId === 'console.repeat.stop' && request.payload?.runId === runId) {
        store.applySessionRepeatSend({ sessionId, runId, status: 'stopped', sentCount: 9 });
      }
    });
    const taskId = await start('device_raw_transmission_send', { sessionId, generation, mode: 'text', payload: 'ping', repeatCount: 0, intervalMs: 50 });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ progress: { status: 'progress', sentCount: 5 } }));
    expect(native.invoke).toHaveBeenCalledWith('send_session_protocol_command', { request: expect.objectContaining({
      commandId: 'console.repeat.start', payload: expect.objectContaining({ count: 0, intervalMs: 50 }),
    }) });
    await expect(run('device_raw_transmission_status', { sessionId, generation })).resolves.toMatchObject({ repeat: { runId } });
    await run('device_raw_transmission_stop', { sessionId, generation, runId });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ state: 'succeeded', result: { status: 'stopped', sentCount: 9 } }));
  });

  it('waits for a PX4 prompt, collects command output from its shell ID, and closes the shell', async () => {
    const { sessionId, generation } = actuatorTarget;
    const store = connect({ id: sessionId, name: 'PX4', parser: { id: 'mavlink' },
      transport: { kind: 'serial', port: 'test', baudRate: 115200 } }, generation);
    const heartbeat = radioHeartbeat(sessionId);
    store.applyDecodedMessages([{ ...heartbeat, fields: heartbeat.fields.map(field => field.key === 'autopilot'
      ? { kind: 'string', key: field.key, value: 'MAV_AUTOPILOT_PX4' } : field) }]);
    const previous = native.invoke.getMockImplementation();
    native.invoke.mockImplementation(async (command: string, args: { request: ProtocolCommandRequest; }) => {
      if (command !== 'send_session_protocol_command') return previous?.(command, args);
      const shellId = args.request.payload?.shellId;
      if (typeof shellId !== 'string') throw new Error('Missing shell ID.');
      const emit = (sequence: number, text: string) => store.applyMavlinkShellOutput([
        { sessionId, shellId, sequence, data: Array.from(new TextEncoder().encode(text)) },
      ]);
      if (args.request.commandId === 'mavlink.shell.open') emit(1, '\r\nnsh> ');
      if (args.request.commandId === 'mavlink.shell.write') emit(2, 'ver all\r\nPX4 simulated version\r\nnsh> ');
    });
    await expect(run('device_px4_shell_run', { ...actuatorTarget, command: 'ver all\nreboot' })).rejects.toThrow('single NSH command');
    const taskId = await start('device_px4_shell_run', { ...actuatorTarget, command: 'ver all' });
    await vi.waitFor(() => expect(getTaskStatus(clientId, taskId)).toMatchObject({ state: 'succeeded', result: {
      command: 'ver all', text: expect.stringContaining('PX4 simulated version'), truncated: false,
    } }));
    const requests = native.invoke.mock.calls.filter(([command]) => command === 'send_session_protocol_command').map(([, { request }]) => request);
    expect(requests.map(request => request.commandId)).toEqual(['mavlink.shell.open', 'mavlink.shell.write', 'mavlink.shell.close']);
    expect(requests[0].payload).toMatchObject({ shellId: taskId, exclusive: true });
    expect(requests[2].payload).toMatchObject({ shellId: taskId });
  });
});
