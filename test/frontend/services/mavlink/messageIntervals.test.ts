import { beforeEach, expect, it, vi } from 'vitest';
import { intervalFromRate, MAX_MESSAGE_INTERVAL_US, messageRateTarget, setMessageInterval } from '@src/services/mavlink/messageIntervals';
import { messageIntervalKey, type MessageIntervalStatus } from '@src/models/mavlink/messageInterval';
import { useSessionStore } from '@src/store/useSessionStore';
import { hammerTelemetryMessages } from '../../fixtures/hammerTelemetry.generated';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send }));
const sid = 'telemetry';
const message = hammerTelemetryMessages[1];
const target = () => messageRateTarget(message)!;
const status = () => useSessionStore.getState().messageIntervalsBySession[sid]?.[messageIntervalKey(target())];
beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-server', host: 'localhost', port: 1 } });
  store.setSessionStatusLocally(sid, 'connected');
  store.applySessionPeers(sid, [{ peerId: 'device', peerAddr: 'device', connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 }]);
  store.applyDecodedMessages(hammerTelemetryMessages);
});

it('converts Hz to representable microseconds and honors the Hammer 2-ms minimum', () => {
  expect(intervalFromRate(.5, target().minIntervalUs)).toBe(2_000_000);
  expect(intervalFromRate(50, target().minIntervalUs)).toBe(20_000);
  expect(intervalFromRate(3, target().minIntervalUs)).toBe(333334);
  expect(intervalFromRate(1_000_000 / MAX_MESSAGE_INTERVAL_US, 2000)).toBe(MAX_MESSAGE_INTERVAL_US);
  for (const rate of [0, -1, NaN, Infinity, 501, .00001]) expect(() => intervalFromRate(rate, 2000)).toThrow();
});
it('targets the clicked peer/system/component and waits for ACK after IPC returns', async () => {
  const request = target();
  await setMessageInterval(request, 2_000_000);
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: sid, generation: 0, peerId: 'device', commandId: 'mavlink.telemetry.interval',
    payload: { requestId: expect.any(String), systemId: 7, componentId: 2, messageId: 200003, intervalUs: 2_000_000 } }));
  expect(status()?.state).toBe('pending');
  useSessionStore.getState().applyMessageIntervals([{ ...status()!, state: 'accepted' }]);
  expect(status()?.state).toBe('accepted');
});
it('serializes changes on one link and retries only an identical unconfirmed request', async () => {
  await setMessageInterval(target(), 20_000);
  const other = messageRateTarget(hammerTelemetryMessages[2])!;
  await expect(setMessageInterval(other, 100_000)).rejects.toThrow('pending');
  useSessionStore.getState().applyMessageIntervals([{ ...status()!, state: 'unconfirmed' }]);
  await expect(setMessageInterval(target(), 100_000)).rejects.toThrow('pending');
  const previous = status()!;
  await setMessageInterval(target(), 20_000);
  expect(status()?.requestId).not.toBe(previous.requestId);
  useSessionStore.getState().applyMessageIntervals([{ ...previous, state: 'accepted', timestampMs: Date.now() + 1000 }]);
  expect(status()?.state).toBe('pending');
  expect(send).toHaveBeenCalledTimes(2);
});
it('preserves rejection details, supports stop/default and ignores late initial progress', async () => {
  await setMessageInterval(target(), -1);
  const pending = status()!;
  useSessionStore.getState().applyMessageIntervals([{ ...pending, state: 'rejected', message: 'DENIED' }, pending]);
  expect(status()).toMatchObject({ state: 'rejected', message: 'DENIED' });
  await setMessageInterval(target(), 0);
  expect(send.mock.calls[1][0].payload.intervalUs).toBe(0);
});
it('waits for duplicate ACKs from a retried request to settle before changing another stream', async () => {
  await setMessageInterval(target(), 20_000);
  const current = status()!;
  useSessionStore.getState().applyMessageIntervals([{ ...current, state: 'accepted', availableAfterMs: Date.now() + 6000 }]);
  const other = messageRateTarget(hammerTelemetryMessages[2])!;
  await expect(setMessageInterval(other, 100_000)).rejects.toThrow('settle');
  expect(send).toHaveBeenCalledTimes(1);
  useSessionStore.getState().applyMessageIntervals([{ ...current, state: 'accepted', availableAfterMs: Date.now() - 1 }]);
  await setMessageInterval(other, 100_000);
  expect(send).toHaveBeenCalledTimes(2);
});
it('rejects stale menus and never exposes rates for heartbeat or read-only logs', async () => {
  const old = target();
  useSessionStore.setState({ sessionGenerationById: { [sid]: 1 } });
  await expect(setMessageInterval(old, 20_000)).rejects.toThrow('connection changed');
  expect(messageRateTarget({ ...message, meta: { ...message.meta, messageId: 0 } })).toBeNull();
  useSessionStore.setState(state => ({ sessionsById: { ...state.sessionsById, [sid]: { ...state.sessionsById[sid], transport: { kind: 'file', path: '/tmp/log.ugs', readOnly: true } } } }));
  expect(target()).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
it('does not let old paused messages control a new connection before that source is seen again', () => {
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connecting' });
  expect(messageRateTarget(message)).toBeNull();
});
it('invalidates pending progress on disconnect and removes it on reconnect', async () => {
  await setMessageInterval(target(), 20_000);
  const request = target();
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'error' });
  expect(useSessionStore.getState().messageIntervalsBySession[sid][messageIntervalKey(request)].state).toBe('unconfirmed');
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connecting' });
  expect(useSessionStore.getState().messageIntervalsBySession[sid]).toBeUndefined();
});
it('does not let IPC completion or a late send error overwrite an acknowledged result', async () => {
  send.mockImplementationOnce(async () => {
    const event: MessageIntervalStatus = { ...status()!, state: 'accepted' };
    useSessionStore.getState().applyMessageIntervals([event]);
    throw new Error('Late IPC error');
  });
  await setMessageInterval(target(), 20_000);
  expect(status()?.state).toBe('accepted');
});
