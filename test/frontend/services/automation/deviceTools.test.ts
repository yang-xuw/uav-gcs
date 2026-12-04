import type { RemoteLogDownloadProgress, RemoteLogEntry, SessionPeerInfo } from '@src/models/session';
import { revokeDeviceHandoffs, useDeviceHandoffStore } from '@src/services/automation/deviceHandoffs';
import { deviceTools } from '@src/services/automation/deviceTools';
import { cancelTask, getTaskStatus, revokeClientTasks, startAutomationTask } from '@src/services/automation/jobs';
import type { AutomationArguments, AutomationContext } from '@src/services/automation/types';
import { createParameterProfile } from '@src/services/mavlink/hammer/parameters/profile';
import { settleConfirmation, useConfirmDialogStore } from '@src/store/useConfirmDialogStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { radioChannels, radioDefinitions, radioHeartbeat, radioParameters } from '../../fixtures/radio';

const bridge = vi.hoisted(() => ({
  setMavlinkParam: vi.fn(),
  refreshMavlinkParams: vi.fn(),
  cancelMavlinkParameterRefresh: vi.fn(),
  readParameterProfileFile: vi.fn(),
  saveParameterBatch: vi.fn(),
  cancelParameterBatch: vi.fn(),
  refreshMavlinkRemoteLogs: vi.fn(),
  downloadMavlinkRemoteLog: vi.fn(),
  cancelMavlinkRemoteLogDownload: vi.fn(),
  deleteMavlinkRemoteLogs: vi.fn(),
  sendSessionProtocolCommand: vi.fn(),
}));
vi.mock('@src/services/SessionBridge', () => bridge);

const identity = { sessionId: 's', generation: 8, systemId: 2, componentId: 1 };
const address = { sessionId: 's', systemId: 2, componentId: 1 };
const target = { generation: 8, systemId: 2, componentId: 1, protocol: 'standard' };
const client = { id: 'device-client', name: 'Device client' };
const checkClient = vi.fn<() => Promise<void>>();
const context: AutomationContext = {
  clientId: client.id,
  clientName: client.name,
  signal: new AbortController().signal,
  selectSection: vi.fn(),
  selectTool: vi.fn(),
  openSettings: vi.fn(),
  authorizePath: async path => path,
  startTask: (label, work) => startAutomationTask(client, label, work, checkClient),
};

function call(name: string, args: AutomationArguments) {
  const tool = deviceTools.find(tool => tool.name === name);
  if (!tool) throw new Error(`Unknown tool ${name}`);
  return tool.run(args, context);
}

function startedTaskId(job: unknown) {
  if (!job || typeof job !== 'object' || !('taskId' in job) || typeof job.taskId !== 'string') {
    throw new Error('Expected a started automation task.');
  }
  return job.taskId;
}

function task(name: string, args: AutomationArguments = {}) {
  return startedTaskId(call(name, { ...identity, ...args }));
}

const status = (taskId: string) => getTaskStatus(client.id, taskId);
const targetParam = {
  ...address, name: 'TEST_LIMIT', value: 1_000_000, paramType: 'MAV_PARAM_TYPE_UINT32',
  paramIndex: 0, paramCount: 1, timestampMs: 100,
};
const logIdentity = { logId: 7, fileName: 'LOG00007.ulg', sizeBytes: 1024 };
const log: RemoteLogEntry = { ...address, ...logIdentity, numLogs: 1, lastLogNum: 7 };
const transfer: RemoteLogDownloadProgress = {
  ...address, logId: log.logId, state: 'downloading', expectedSizeBytes: log.sizeBytes, receivedSizeBytes: 64, missingRanges: [],
};

function loadHammerRadio() {
  const store = useSessionStore.getState();
  const params = radioParameters('s');
  const definitions = radioDefinitions('s');
  store.applyMavlinkParams(params);
  store.applyParameterDefinitions([definitions]);
  store.applyParameterActivity([{ ...address, protocol: 'hammer', state: 'ready', total: params.length, received: params.length, timestampMs: Date.now() }]);
  return { params, metadataHash: definitions.metadataHash };
}

beforeEach(() => {
  for (const command of Object.values(bridge)) command.mockReset().mockResolvedValue(undefined);
  checkClient.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: 's', name: 'Live flight controller', parser: { id: 'mavlink' }, transport: { kind: 'serial', port: 'USB', baudRate: 115200 } });
  useSessionStore.setState({ sessionGenerationById: { s: identity.generation } });
  store.applySessionStatus({ sessionId: 's', status: 'connected' });
  store.applyDecodedMessages([radioHeartbeat('s')]);
});

afterEach(() => {
  revokeDeviceHandoffs();
  revokeClientTasks();
  if (useConfirmDialogStore.getState().current) settleConfirmation(false);
});

describe('device identity and transactions', () => {
  it('cancels the exact active parameter refresh and retains the confirmed cancellation result', async () => {
    const taskId = task('device_parameter_refresh', { protocol: 'hammer' });
    const store = useSessionStore.getState();
    const activity = useSessionStore.getState().parameterActivityBySession.s['local:2/1'];
    expect(activity.requestId).toEqual(expect.any(String));
    await vi.waitFor(() => expect(status(taskId)).toMatchObject({ cancellable: true }));
    await expect(call('device_parameter_refresh_stop', { ...identity, requestId: 'old' })).rejects.toThrow('no longer active');
    bridge.cancelMavlinkParameterRefresh.mockImplementation(async () => {
      store.applyParameterActivity([{ ...activity, state: 'ready', message: 'Parameter download stopped' }]);
    });
    cancelTask(client.id, taskId);
    await vi.waitFor(() => expect(status(taskId)).toMatchObject({ state: 'cancelled', result: { requestId: activity.requestId } }));
    expect(bridge.cancelMavlinkParameterRefresh).toHaveBeenCalledWith('s', undefined,
      { systemId: 2, componentId: 1, requestId: activity.requestId, peerConnectedAtMs: undefined }, 8);
  });
  it('returns the live device identity and rejects a stale peer incarnation', () => {
    const store = useSessionStore.getState();
    const peer: SessionPeerInfo = {
      peerId: 'tcp-1', peerAddr: '127.0.0.1:14550', connected: true, connectedAtMs: 11, rxBytes: 30, txBytes: 0,
    };
    store.addSession({ id: 'server', name: 'Server', parser: { id: 'mavlink' }, transport: { kind: 'tcp-server', host: '127.0.0.1', port: 1 } });
    useSessionStore.setState(state => ({ sessionGenerationById: { ...state.sessionGenerationById, server: 2 } }));
    store.applySessionStatus({ sessionId: 'server', status: 'connected' });
    store.applySessionPeers('server', [peer]);
    store.applyDecodedMessages([{ ...radioHeartbeat('server'), peerId: peer.peerId }]);
    const server = { ...identity, sessionId: 'server', generation: 2, peerId: peer.peerId, peerConnectedAtMs: peer.connectedAtMs };
    expect(call('device_list', { sessionId: 'server' })).toMatchObject({ items: [{ target: server, family: 'generic' }] });
    store.applySessionPeers('server', [{ ...peer, connectedAtMs: 12 }]);
    expect(() => call('device_parameters', server)).toThrow('peer changed');
  });

  it('rechecks the parameter baseline after the client access check', async () => {
    const store = useSessionStore.getState();
    const access = new EventTarget();
    checkClient.mockImplementationOnce(() => new Promise<void>(resolve => access.addEventListener('checked', () => resolve(), { once: true })));
    store.applyMavlinkParams([targetParam]);
    const id = task('device_parameter_set', { name: targetParam.name, value: 2_000_000 });
    await vi.waitFor(() => expect(checkClient).toHaveBeenCalledOnce());
    expect(status(id)).toMatchObject({ state: 'running', cancellable: true });
    expect(bridge.setMavlinkParam).not.toHaveBeenCalled();
    store.applyMavlinkParams([{ ...targetParam, value: 1_500_000, timestampMs: 101 }]);
    access.dispatchEvent(new Event('checked'));
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'failed', error: expect.stringContaining('changed') }));
    expect(bridge.setMavlinkParam).not.toHaveBeenCalled();
  });

  it('submits a parameter write without a dialog and reports a different integer reply as rejected', async () => {
    const store = useSessionStore.getState();
    store.applyMavlinkParams([targetParam]);
    const id = task('device_parameter_set', { name: targetParam.name, value: 2_000_000 });
    await vi.waitFor(() => expect(bridge.setMavlinkParam).toHaveBeenCalledOnce());
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(bridge.setMavlinkParam).toHaveBeenCalledWith('s', expect.objectContaining({
      name: targetParam.name, systemId: 2, componentId: 1, value: 2_000_000,
    }), undefined, 8);
    expect(status(id)).toMatchObject({ state: 'running', cancellable: false });
    store.applyMavlinkParams([{ ...targetParam, value: 2_000_001, timestampMs: 101 }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({
      state: 'failed', result: { state: 'rejected', currentValue: 2_000_001 },
    }));
  });

  it('requires a fresh disarmed heartbeat for a parameter write', async () => {
    const store = useSessionStore.getState();
    store.applyMavlinkParams([targetParam]);
    store.applyDecodedMessages([radioHeartbeat('s', true)]);
    const id = task('device_parameter_set', { name: targetParam.name, value: 2_000_000 });
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'failed', error: expect.stringContaining('disarmed heartbeat') }));
    expect(bridge.setMavlinkParam).not.toHaveBeenCalled();
  });

  it('saves Hammer radio configuration using the binding, full baseline, and verification state', async () => {
    const store = useSessionStore.getState();
    const { params, metadataHash } = loadHammerRadio();
    const changes = [{ name: 'rc.roll', value: 8 }];
    expect(call('device_configuration_preview', { ...identity, area: 'radio', changes })).toMatchObject({
      changes: [{ name: 'rc.roll', parameterId: params[0].parameterId, current: 1, value: 8 }], issues: [],
    });
    const id = task('device_configuration_apply', { area: 'radio', changes });
    await vi.waitFor(() => expect(bridge.saveParameterBatch).toHaveBeenCalledOnce());
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(bridge.saveParameterBatch).toHaveBeenCalledWith('s', identity, expect.any(String),
      expect.arrayContaining([{ parameterId: params[1].parameterId, value: 2 }]),
      [{ parameterId: params[0].parameterId, value: 8 }], metadataHash, 'configuration', 8);
    const batch = useSessionStore.getState().parameterBatchesBySession.s['local:2/1'];
    store.applyParameterBatches([{ ...batch, state: 'failed', items: batch.items.map(item => ({ ...item, state: 'storage-error' })) }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'partial', result: { items: [{ state: 'storage-error' }] } }));
  });

  it('applies only the selected Hammer profile parameters without a dialog', async () => {
    const { params: [roll, pitch], metadataHash } = loadHammerRadio();
    const profile = createParameterProfile([{ ...roll, value: 8 }, { ...pitch, value: 9 }], metadataHash, 'all');
    bridge.readParameterProfileFile.mockResolvedValue(JSON.stringify(profile));
    const id = startedTaskId(await call('device_parameter_import_apply', { ...identity, path: '/permitted/profile.json', names: [roll.name] }));
    await vi.waitFor(() => expect(bridge.saveParameterBatch).toHaveBeenCalledOnce());
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(bridge.saveParameterBatch).toHaveBeenCalledWith('s', identity, expect.any(String),
      [{ parameterId: roll.parameterId, value: roll.value }], [{ parameterId: roll.parameterId, value: 8 }], metadataHash, undefined, 8);
    const store = useSessionStore.getState();
    const batch = store.parameterBatchesBySession.s['local:2/1'];
    store.applyParameterBatches([{ ...batch, state: 'complete', items: batch.items.map(item => ({ ...item, state: 'verified' })) }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'succeeded', result: { itemStates: { verified: 1 } } }));
  });

  it('submits a message rate change without a dialog and waits for its device acknowledgement', async () => {
    const store = useSessionStore.getState();
    const message = radioChannels('s');
    store.applyDecodedMessages([message]);
    const id = task('device_message_rate_set', { messageKey: message.messageKey, mode: 'rate', rateHz: 2 });
    await vi.waitFor(() => expect(bridge.sendSessionProtocolCommand).toHaveBeenCalledOnce());
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(bridge.sendSessionProtocolCommand).toHaveBeenCalledWith({
      sessionId: 's', generation: 8, peerId: undefined, commandId: 'mavlink.telemetry.interval',
      payload: { requestId: expect.any(String), systemId: 2, componentId: 1, messageId: 65, intervalUs: 500_000 },
    });
    expect(status(id)).toMatchObject({ state: 'running', cancellable: false });
    const [pending] = Object.values(useSessionStore.getState().messageIntervalsBySession.s);
    store.applyMessageIntervals([{ ...pending, state: 'accepted', timestampMs: pending.timestampMs + 1 }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'succeeded', result: { state: 'accepted' } }));
  });
});

describe('vehicle logs and operator drafts', () => {
  beforeEach(() => useSessionStore.getState().applyRemoteLogCatalog({ sessionId: 's', entries: [log] }));

  it('rejects deletion when the selected file no longer matches the current catalog', async () => {
    useSessionStore.getState().applyRemoteLogCatalog({ sessionId: 's', entries: [{ ...log, sizeBytes: log.sizeBytes + 1 }] });
    const id = task('device_log_delete', { logs: [logIdentity] });
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'failed', error: expect.stringContaining('no longer matches') }));
    expect(bridge.deleteMavlinkRemoteLogs).not.toHaveBeenCalled();
  });

  it('deletes the exact selected log through the native transaction without a dialog', async () => {
    const id = task('device_log_delete', { logs: [logIdentity] });
    expect(useConfirmDialogStore.getState().current).toBeNull();
    expect(bridge.deleteMavlinkRemoteLogs).toHaveBeenCalledWith('s', [7], undefined, target);
    useSessionStore.getState().applyRemoteLogDeleteProgress([{
      ...address, state: 'complete', totalCount: 1, completedCount: 1, deletedLogIds: [7], failures: [],
    }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'succeeded', result: { deletedLogIds: [7] } }));
  });

  it('waits to cancel a submitted download until its matching native progress arrives and retains the result', async () => {
    const id = task('device_log_download', logIdentity);
    expect(bridge.downloadMavlinkRemoteLog).toHaveBeenCalledWith('s', 7, undefined, target);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'running', cancellable: true }));
    cancelTask(client.id, id);
    expect(bridge.cancelMavlinkRemoteLogDownload).not.toHaveBeenCalled();
    useSessionStore.getState().applyRemoteLogDownloadProgress([{ ...transfer, logId: 8 }]);
    expect(bridge.cancelMavlinkRemoteLogDownload).not.toHaveBeenCalled();
    useSessionStore.getState().applyRemoteLogDownloadProgress([transfer]);
    expect(bridge.cancelMavlinkRemoteLogDownload).toHaveBeenCalledWith('s', undefined, { ...target, logId: log.logId });
    useSessionStore.getState().applyRemoteLogDownloadProgress([{ ...transfer, state: 'cancelled', localPath: '/tmp/log.partial.ulg' }]);
    await vi.waitFor(() => expect(status(id)).toMatchObject({ state: 'cancelled', result: { localPath: '/tmp/log.partial.ulg' } }));
  });

  it('stages a console draft without passing bytes to IPC and removes it when the client is revoked', () => {
    const staged = call('device_raw_transmission_prepare', { sessionId: 's', generation: 8,
      mode: 'hex', payload: '0a B1', repeatCount: 2, intervalMs: 250 });
    expect(staged).toMatchObject({ state: 'awaiting_operator' });
    expect(useSessionStore.getState().activePanelBySession.s).toBe('io');
    expect(useDeviceHandoffStore.getState().sessionDrafts['raw:s']).toMatchObject({ payload: '0a B1', repeatCount: 2, intervalMs: 250 });
    expect(bridge.sendSessionProtocolCommand).not.toHaveBeenCalled();
    expect(useSessionStore.getState().repeatSendBySession.s).toBeUndefined();
    revokeDeviceHandoffs(client.id);
    expect(useDeviceHandoffStore.getState().sessionDrafts['raw:s']).toBeUndefined();
  });
});
