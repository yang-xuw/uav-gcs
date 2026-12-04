import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestParameters, startAutomaticParameterReads } from '@src/services/mavlink/parameters/requests';
import { useSessionStore } from '@src/store/useSessionStore';
import type { ParameterActivity } from '@src/models/parameters';
import { radioHeartbeat } from '../../../fixtures/radio';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: refresh }));
const sid = 'auto';
const disposers: Array<() => void> = [];
const settle = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
function start() { const stop = startAutomaticParameterReads(); disposers.push(stop); return stop; }
function heartbeat(systemId = 2, peerId?: string, gcs = false) {
  const message = radioHeartbeat(sid, false);
  useSessionStore.getState().applyDecodedMessages([{ ...message, peerId, messageKey: `heartbeat:${peerId}:${systemId}`,
    meta: { ...message.meta, systemId }, fields: [...message.fields, { kind: 'string', key: 'mavtype', value: gcs ? 'MAV_TYPE_GCS' : 'MAV_TYPE_QUADROTOR' }] }]);
}
function activity(systemId: number, state: ParameterActivity['state'], peerId?: string) {
  useSessionStore.getState().applyParameterActivity([{ sessionId: sid, systemId, componentId: 1, peerId,
    protocol: 'hammer', state, received: 0, total: 0, timestampMs: Date.now() }]);
}
beforeEach(() => {
  refresh.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
});
afterEach(() => { disposers.splice(0).forEach(stop => stop()); });

it('reads after connection and heartbeat without a mounted parameter page, once per connection', async () => {
  start(); heartbeat(); await settle(); expect(refresh).not.toHaveBeenCalled();
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connected' });
  await settle(); expect(refresh).toHaveBeenCalledWith(sid, undefined, { systemId: 2, componentId: 1, protocol: 'auto', requestId: expect.any(String) });
  activity(2, 'ready'); heartbeat(); await settle(); expect(refresh).toHaveBeenCalledOnce();
  await requestParameters(sid, { systemId: 2, componentId: 1 });
  expect(refresh).toHaveBeenCalledOnce();
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connecting' });
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connected' });
  await settle(); expect(refresh).toHaveBeenCalledOnce();
  heartbeat(); await settle(); expect(refresh).toHaveBeenCalledTimes(2);
});

it('does not read from GCS, file sessions, other parsers or disconnected peers', async () => {
  const store = useSessionStore.getState();
  store.setSessionStatusLocally(sid, 'connected');
  start(); heartbeat(1, undefined, true); heartbeat(2, 'offline'); await settle();
  expect(refresh).not.toHaveBeenCalled();
  store.addSession({ id: 'file', name: 'Archive', parser: { id: 'mavlink' }, transport: { kind: 'file', path: '/tmp/data.ugs', readOnly: true } });
  store.addSession({ id: 'raw', name: 'Raw', parser: { id: 'raw' }, transport: { kind: 'tcp-client', host: 'localhost', port: 2 } });
  for (const id of ['file', 'raw']) { store.setSessionStatusLocally(id, 'connected'); store.applyDecodedMessages([radioHeartbeat(id, false)]); }
  await settle(); expect(refresh).not.toHaveBeenCalled();
});

it('serializes devices on each peer while independent peers can read concurrently', async () => {
  const store = useSessionStore.getState();
  store.setSessionStatusLocally(sid, 'connected');
  store.applySessionPeers(sid, ['a', 'b'].map(peerId => ({ peerId, peerAddr: peerId, connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 })));
  start(); heartbeat(1, 'a'); heartbeat(2, 'a'); heartbeat(3, 'b'); await settle();
  expect(refresh.mock.calls.map(([, peer, target]) => [peer, target.systemId])).toEqual([['a', 1], ['b', 3]]);
  activity(1, 'ready', 'a'); await settle();
  expect(refresh.mock.calls[2]).toEqual([sid, 'a', { systemId: 2, componentId: 1, protocol: 'auto', requestId: expect.any(String) }]);
});

it('waits for parameter writes and batches before starting a read', async () => {
  const store = useSessionStore.getState(); store.setSessionStatusLocally(sid, 'connected');
  store.applyParameterBatches([{ sessionId: sid, systemId: 1, componentId: 1, batchId: 'save', state: 'writing', timestampMs: Date.now(), items: [] }]);
  start(); heartbeat(); await settle(); expect(refresh).not.toHaveBeenCalled();
  useSessionStore.setState({ pendingMavlinkParamWritesBySession: { [sid]: { 'local:1/1:test': { requestId: 'write', name: 'test', value: 1, baselineTimestampMs: 0 } } } });
  store.applyParameterBatches([{ sessionId: sid, systemId: 1, componentId: 1, batchId: 'save', state: 'complete', timestampMs: Date.now(), items: [] }]);
  await settle(); expect(refresh).not.toHaveBeenCalled();
  store.clearPendingMavlinkParameterWrites(sid); await settle(); expect(refresh).toHaveBeenCalledOnce();
});

it('keeps errors visible without retry loops and permits an explicit Refresh', async () => {
  useSessionStore.getState().setSessionStatusLocally(sid, 'connected');
  refresh.mockRejectedValueOnce(new Error('Offline')); start(); heartbeat(); await settle();
  expect(useSessionStore.getState().parameterActivityBySession[sid]['local:2/1'].state).toBe('error');
  heartbeat(); await settle(); expect(refresh).toHaveBeenCalledOnce();
  await requestParameters(sid, { systemId: 2, componentId: 1 }, 'auto', 'refresh');
  expect(refresh).toHaveBeenCalledTimes(2);
});

it('ignores a late rejection from the previous connection', async () => {
  const store = useSessionStore.getState(); store.setSessionStatusLocally(sid, 'connected');
  let reject!: (reason: Error) => void;
  refresh.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
  start(); heartbeat(); await settle();
  store.applySessionStatus({ sessionId: sid, status: 'connecting' });
  useSessionStore.setState({ sessionGenerationById: { [sid]: 2 } });
  store.applySessionStatus({ sessionId: sid, status: 'connected' }); heartbeat(); await settle();
  activity(2, 'ready'); reject(new Error('Old request')); await settle();
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(useSessionStore.getState().parameterActivityBySession[sid]['local:2/1'].state).toBe('ready');
  expect(useSessionStore.getState().workspaceErrorsBySession[sid]).toBeUndefined();
});

it('reuses an existing read across subscriptions and disposes scheduled work', async () => {
  useSessionStore.getState().setSessionStatusLocally(sid, 'connected'); heartbeat();
  const cancelled = start(); cancelled(); await settle(); expect(refresh).not.toHaveBeenCalled();
  const stop = start(); start(); await settle(); expect(refresh).toHaveBeenCalledOnce();
  activity(2, 'ready'); stop(); start(); await settle(); expect(refresh).toHaveBeenCalledOnce();
});

it('reads again after a peer reconnects while the server session remains connected', async () => {
  const store = useSessionStore.getState(); store.setSessionStatusLocally(sid, 'connected');
  const peer = { peerId: 'a', peerAddr: 'a', connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 };
  store.applySessionPeers(sid, [peer]); start(); heartbeat(2, 'a'); await settle();
  activity(2, 'ready', 'a');
  store.applySessionPeers(sid, [{ ...peer, connected: false }]); await settle();
  store.applySessionPeers(sid, [{ ...peer, connected: true, connectedAtMs: 2 }]); await settle();
  expect(refresh).toHaveBeenCalledTimes(2);
});
