import { beforeEach, expect, it } from 'vitest';
import { MIB } from '@src/models/bufferLimits';
import { useSessionStore } from '@src/store/useSessionStore';
import { tuningTelemetryMessages } from '../../fixtures/tuningTelemetry.generated';

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 'tuning', name: 'Vehicle', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
});
it('collects parsed responses without an open panel and clears them with connection/session lifecycle', () => {
  const store = useSessionStore.getState(); store.applyDecodedMessages(tuningTelemetryMessages);
  expect(Object.values(useSessionStore.getState().tuningTelemetryBySession.tuning.samples).reduce((sum, series) => sum + series.length, 0)).toBe(36);
  store.clearChannelSamples('tuning'); expect(useSessionStore.getState().tuningTelemetryBySession.tuning.samples).toEqual({});
  store.applyDecodedMessages(tuningTelemetryMessages); store.applySessionStatus({ sessionId: 'tuning', status: 'connecting' });
  expect(useSessionStore.getState().tuningTelemetryBySession.tuning).toBeUndefined();
  store.applyDecodedMessages(tuningTelemetryMessages); store.removeSessionDef('tuning');
  expect(useSessionStore.getState().tuningTelemetryBySession.tuning).toBeUndefined();
});
it('charges response histories to the adaptive budget and evicts old chunks under live memory pressure', () => {
  const store = useSessionStore.getState(), message = tuningTelemetryMessages[0];
  useSessionStore.setState({ cacheBudgetBytes: 8 * MIB });
  for (let start = 0; start < 15000; start += 3000) store.applyDecodedMessages(Array.from({ length: 3000 }, (_, i) => ({ ...message, timestampMs: 100000 + start + i })));
  let state = useSessionStore.getState();
  expect(state.cacheUsageBySession.tuning.samples).toBe(90000);
  expect(state.cacheEstimatedBytes).toBeGreaterThan(MIB);
  useSessionStore.setState({ cacheBudgetBytes: MIB }); state = useSessionStore.getState();
  expect(state.cacheEstimatedBytes).toBeLessThanOrEqual(MIB); expect(state.cacheUsageBySession.tuning.evictedSamples).toBeGreaterThan(0);
  for (const series of Object.values(state.tuningTelemetryBySession.tuning.samples)) if (series.length) expect(series.at(-1)!.timestampMs).toBe(114999);
});
it('clears one peer without dropping another peer and keeps non-MAVLink parsing independent', () => {
  const store = useSessionStore.getState(), first = tuningTelemetryMessages[0];
  store.applyDecodedMessages([first, { ...first, peerId: 'peer-a', messageKey: 'peer-a:ATTITUDE' }]);
  store.clearChannelSamples('tuning', 'peer-a');
  expect(Object.values(useSessionStore.getState().tuningTelemetryBySession.tuning.samples).every(series => !series.at(0)?.peerId)).toBe(true);
  store.addSession({ id: 'raw', name: 'Raw', parser: { id: 'raw' }, transport: { kind: 'tcp-client', host: 'localhost', port: 2 } });
  store.applyDecodedMessages([{ ...first, sessionId: 'raw' }]);
  expect(useSessionStore.getState().tuningTelemetryBySession.raw).toBeUndefined();
});
