import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MavlinkParameterValue } from '@src/models/session';
import type { ParameterActivity } from '@src/models/parameters';
import { useSessionStore } from '@src/store/useSessionStore';
import { mavlinkParamKey } from '@src/store/session/mavlinkStats';

const param: MavlinkParameterValue = { sessionId: 's', peerId: 'p', systemId: 1, componentId: 1, name: 'system.serial',
  paramType: 'HAMMER_PARAM_TYPE_5', protocol: 'hammer', parameterId: 42, value: '18446744073709551615', elementCount: 1,
  valueSize: 8, timestampMs: 10, paramIndex: 0, paramCount: 1 };
const activity = (patch: Partial<ParameterActivity> = {}): ParameterActivity => ({ sessionId: 's', peerId: 'p', systemId: 1, componentId: 1,
  protocol: 'hammer', state: 'saved', received: 1, total: 1, parameterId: 42, requestId: 'save-1', timestampMs: 20, ...patch });
beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 's', name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'udp', localHost: '0.0.0.0', localPort: 14550 } });
});
afterEach(() => vi.useRealTimers());
function pending() {
  useSessionStore.getState().trackMavlinkParameterWrite('s', mavlinkParamKey(param), { requestId: 'save-1', name: param.name, value: param.value, protocol: 'hammer', baselineTimestampMs: 1 });
}
it('uses stable IDs even when parameter names change', () => {
  useSessionStore.getState().applyMavlinkParams([param, { ...param, name: 'renamed.serial' }]);
  expect(Object.values(useSessionStore.getState().mavlinkParamsBySession.s)).toHaveLength(1);
});
it('read values do not falsely confirm a Hammer save and acknowledgements are scoped by peer and parameter', () => {
  pending();
  useSessionStore.getState().applyMavlinkParams([param]);
  expect(useSessionStore.getState().pendingMavlinkParamWritesBySession.s[mavlinkParamKey(param)]).toBeTruthy();
  for (const mismatch of [{ peerId: 'other' }, { parameterId: 99 }, { requestId: 'old' }]) {
    useSessionStore.getState().applyParameterActivity([activity(mismatch)]);
    expect(useSessionStore.getState().pendingMavlinkParamWritesBySession.s[mavlinkParamKey(param)]).toBeTruthy();
  }
  useSessionStore.getState().applyParameterActivity([activity()]);
  expect(useSessionStore.getState().pendingMavlinkParamWritesBySession.s).toBeUndefined();
});
it('storage failure keeps the new RAM value and reports that persistence failed', () => {
  pending(); useSessionStore.getState().applyMavlinkParams([param]);
  useSessionStore.getState().applyParameterActivity([activity({ state: 'storage-error', message: 'RAM updated, FRAM save failed' })]);
  expect(useSessionStore.getState().pendingMavlinkParamWritesBySession.s).toBeUndefined();
  expect(useSessionStore.getState().mavlinkParamsBySession.s[mavlinkParamKey(param)].value).toBe(param.value);
  expect(useSessionStore.getState().workspaceErrorsBySession.s).toContain('FRAM save failed');
});
it('refreshing a target preserves other peers and components', () => {
  useSessionStore.getState().applyMavlinkParams([param, { ...param, componentId: 2 }, { ...param, peerId: 'other' }]);
  useSessionStore.getState().clearMavlinkParams('s', 'p', { systemId: 1, componentId: 1 });
  expect(Object.values(useSessionStore.getState().mavlinkParamsBySession.s)).toHaveLength(2);
});

it('a connection loss leaves an in-flight save explicitly unconfirmed', () => {
  useSessionStore.getState().applyParameterActivity([activity({ state: 'writing' })]);
  useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'error', message: 'Link closed' });
  expect(useSessionStore.getState().parameterActivityBySession.s['p:1/1'].state).toBe('unconfirmed');
});

it('a peer disconnect interrupts its parameter operations without stopping other peers', () => {
  const peer = { peerId: 'p', peerAddr: '127.0.0.1:6000', connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 };
  useSessionStore.getState().applySessionPeers('s', [peer, { ...peer, peerId: 'other' }]);
  pending();
  useSessionStore.getState().applyParameterActivity([
    activity({ state: 'writing' }), activity({ state: 'loading', peerId: 'other', requestId: null }),
  ]);
  useSessionStore.getState().applySessionPeers('s', [{ ...peer, connected: false }, { ...peer, peerId: 'other' }]);
  const state = useSessionStore.getState();
  expect(state.parameterActivityBySession.s['p:1/1'].state).toBe('unconfirmed');
  expect(state.parameterActivityBySession.s['other:1/1'].state).toBe('loading');
  expect(state.pendingMavlinkParamWritesBySession.s[mavlinkParamKey(param)]).toBeUndefined();
});
