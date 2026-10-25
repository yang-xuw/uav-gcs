import { beforeEach, expect, it, vi } from 'vitest';
import { applyParameterProfile, captureParameterProfile, type ProfileDeviceContext } from '@src/services/mavlink/hammer/parameters/profileActions';
import { createParameterProfile } from '@src/services/mavlink/hammer/parameters/profile';
import { useSessionStore } from '@src/store/useSessionStore';
import { hammerParameter } from '../../../../fixtures/parameters';
import { radioHeartbeat } from '../../../../fixtures/radio';

const saveBatch = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ saveParameterBatch: saveBatch }));
const context: ProfileDeviceContext = { sessionId: 'params', generation: 0, target: { systemId: 2, componentId: 1 } };
const params = [hammerParameter({ paramCount: 2 }), hammerParameter({ parameterId: 90, name: 'other', value: .2, paramCount: 2 })];
const profile = createParameterProfile(params, 'old');
const selected = new Set([params[0].name]);

beforeEach(() => {
  saveBatch.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: 'params', name: 'Controller', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  store.setSessionStatusLocally('params', 'connected');
  store.applyDecodedMessages([radioHeartbeat('params')]);
  store.applyMavlinkParams(params);
  store.applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: 2, total: 2, timestampMs: Date.now() }]);
  store.applyParameterDefinitions([{ sessionId: 'params', systemId: 2, componentId: 1, metadataHash: 'current',
    actuatorCapabilities: { state: 'missing', value: null, message: null }, timestampMs: Date.now() }]);
});

it('exports the complete selected target and submits only checked names with current IDs and metadata', async () => {
  useSessionStore.getState().applyMavlinkParams([hammerParameter({ systemId: 3, name: 'another_device' })]);
  expect(captureParameterProfile(context).profile.parameters).toHaveLength(2);
  await applyParameterProfile(context, profile, selected);
  expect(saveBatch).toHaveBeenCalledOnce();
  expect(saveBatch.mock.calls[0]).toEqual(['params', context.target, expect.stringContaining('parameter-profile:'),
    [{ parameterId: 42, value: .15 }], [{ parameterId: 42, value: .15 }], 'current']);
  expect(useSessionStore.getState().parameterBatchesBySession.params['local:2/1'].state).toBe('checking');
});

it('allows compatible selections while unchecked parameters are absent or incompatible', async () => {
  const modified = { ...profile, parameters: [profile.parameters[0], { ...profile.parameters[1], name: 'not_on_this_firmware' }] };
  await applyParameterProfile(context, modified, selected);
  expect(saveBatch).toHaveBeenCalledOnce();
});

it('blocks empty/foreign selections, incomplete reads, active writes and armed vehicles', async () => {
  await expect(applyParameterProfile(context, profile, new Set())).rejects.toThrow('Select');
  await expect(applyParameterProfile(context, profile, new Set(['foreign']))).rejects.toThrow('outside');
  useSessionStore.getState().applyDecodedMessages([radioHeartbeat('params', true)]);
  await expect(applyParameterProfile(context, profile, selected)).rejects.toThrow('disarmed');
  useSessionStore.getState().applyDecodedMessages([radioHeartbeat('params')]);
  useSessionStore.setState({ pendingMavlinkParamWritesBySession: { params: { 'local:2/1:hammer/90': { requestId: 'write', name: 'other', value: 1, baselineTimestampMs: 0 } } } });
  await expect(applyParameterProfile(context, profile, selected)).rejects.toThrow('operation');
  useSessionStore.getState().clearPendingMavlinkParameterWrites('params');
  useSessionStore.getState().clearMavlinkParams('params');
  expect(() => captureParameterProfile(context)).toThrow('complete');
  expect(saveBatch).not.toHaveBeenCalled();
});

it('blocks changed connections and disconnected or replaced peers', async () => {
  useSessionStore.setState({ sessionGenerationById: { params: 1 } });
  await expect(applyParameterProfile(context, profile, selected)).rejects.toThrow('connection changed');
  useSessionStore.setState({ sessionGenerationById: { params: 0 } });
  const peerContext = { ...context, target: { ...context.target, peerId: 'a' }, peerConnectedAtMs: 1 };
  useSessionStore.getState().applySessionPeers('params', [{ peerId: 'a', peerAddr: 'a', connected: true, connectedAtMs: 2, rxBytes: 0, txBytes: 0 }]);
  await expect(applyParameterProfile(peerContext, profile, selected)).rejects.toThrow('connection changed');
  expect(saveBatch).not.toHaveBeenCalled();
});

it('requires a fresh read after an unconfirmed write instead of backing up uncertain values', async () => {
  const store = useSessionStore.getState();
  const activity = store.parameterActivityBySession.params['local:2/1'];
  store.applyParameterActivity([{ ...activity, state: 'unconfirmed', timestampMs: Date.now() }]);
  expect(() => captureParameterProfile(context)).toThrow('complete');
  await expect(applyParameterProfile(context, profile, selected)).rejects.toThrow('complete');
  expect(saveBatch).not.toHaveBeenCalled();
});

it('retains a failed save in the store and ignores late errors after reconnect or completed progress', async () => {
  let reject!: (error: Error) => void;
  saveBatch.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  const first = applyParameterProfile(context, profile, selected);
  reject(new Error('Native failure'));
  await first;
  expect(useSessionStore.getState().parameterBatchesBySession.params['local:2/1']).toMatchObject({ state: 'failed', message: 'Error: Native failure' });
  saveBatch.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  const second = applyParameterProfile(context, profile, selected);
  const running = useSessionStore.getState().parameterBatchesBySession.params['local:2/1'];
  useSessionStore.getState().applyParameterBatches([{ ...running, state: 'complete', timestampMs: Date.now() }]);
  reject(new Error('Late error'));
  await second;
  expect(useSessionStore.getState().parameterBatchesBySession.params['local:2/1'].state).toBe('complete');
  saveBatch.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  const third = applyParameterProfile(context, profile, selected);
  useSessionStore.setState({ sessionGenerationById: { params: 1 }, parameterBatchesBySession: {} });
  reject(new Error('Old connection'));
  await third;
  expect(useSessionStore.getState().parameterBatchesBySession.params).toBeUndefined();
});
