import { beforeEach, expect, it } from 'vitest';
import { useSessionStore } from '@src/store/useSessionStore';
import { vehicleTargets } from '@src/services/mavlink/vehicleProfiles';
import { radioHeartbeat, radioParameters } from '../../fixtures/radio';
import { tuningParameters } from '../../fixtures/tuning';

const sid = 'vehicles';
const targets = (peer: string | null = null) => {
  const state = useSessionStore.getState();
  return vehicleTargets(state.mavlinkProtocolStatsBySession[sid]?.sources ?? {}, state.mavlinkParamsBySession[sid] ?? {}, state.hammerDevicesBySession[sid] ?? {}, peer);
};
const heartbeat = (systemId: number, autopilot: string, peerId?: string) => {
  const message = radioHeartbeat(sid, false);
  return { ...message, peerId, messageKey: `heartbeat:${peerId}:${systemId}`, meta: { ...message.meta, systemId },
    fields: message.fields.map(field => field.key === 'autopilot' ? { kind: 'string' as const, key: field.key, value: autopilot } : field) };
};
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sid, name: 'Devices', parser: { id: 'mavlink' }, transport: { kind: 'tcp-server', host: 'localhost', port: 1 } });
});

it('distinguishes PX4, confirmed Hammer and ordinary MAVLink at each peer/system/component', () => {
  const store = useSessionStore.getState();
  store.applyDecodedMessages([heartbeat(2, '12', 'px4'), heartbeat(2, 'MAV_AUTOPILOT_GENERIC', 'hammer'), heartbeat(3, 'MAV_AUTOPILOT_GENERIC', 'generic')]);
  store.applyMavlinkParams(radioParameters().map(param => ({ ...param, sessionId: sid, peerId: 'hammer' })));
  expect(targets('px4')[0]).toMatchObject({ family: 'px4', features: ['parameters', 'logs', 'shell'] });
  expect(targets('hammer')[0]).toMatchObject({ family: 'hammer', features: ['parameters', 'logs', 'radio'] });
  expect(targets('generic')[0]).toMatchObject({ family: 'generic', features: ['parameters', 'logs'] });
});

it('does not treat an outgoing Hammer probe or similarly named standard parameters as extension support', () => {
  const store = useSessionStore.getState();
  store.applyDecodedMessages([heartbeat(2, 'MAV_AUTOPILOT_GENERIC')]);
  store.applyParameterActivity([{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'loading', received: 0, total: 0, timestampMs: 1 }]);
  store.applyMavlinkParams(tuningParameters().map(param => ({ ...param, sessionId: sid, protocol: 'standard' })));
  expect(targets()[0].family).toBe('generic');
  expect(targets()[0].features).toEqual(['parameters', 'logs']);
});

it('retains capabilities during refresh, updates them after a full read, and clears identity on reconnect', () => {
  const store = useSessionStore.getState();
  store.applyDecodedMessages([heartbeat(2, 'MAV_AUTOPILOT_GENERIC')]);
  store.applyMavlinkParams([...radioParameters(), ...tuningParameters()].map(param => ({ ...param, sessionId: sid })));
  const activity = { sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer' as const, received: 0, total: 0 };
  store.applyParameterActivity([{ ...activity, state: 'loading', timestampMs: 1 }]);
  store.clearMavlinkParams(sid);
  expect(targets()[0].features).toEqual(['parameters', 'logs', 'radio', 'tuning']);
  store.applyMavlinkParams(tuningParameters().map(param => ({ ...param, sessionId: sid })));
  store.applyParameterActivity([{ ...activity, state: 'ready', timestampMs: 2 }]);
  expect(targets()[0].features).toEqual(['parameters', 'logs', 'tuning']);
  store.applySessionStatus({ sessionId: sid, status: 'connecting' });
  expect(targets()).toEqual([]);
  store.applyDecodedMessages([heartbeat(2, 'MAV_AUTOPILOT_GENERIC')]);
  expect(targets()[0].family).toBe('generic');
  store.removeSessionDef(sid);
  expect(useSessionStore.getState().hammerDevicesBySession[sid]).toBeUndefined();
});

it('requires compatible parameter shapes before exposing a configuration page', () => {
  const store = useSessionStore.getState();
  store.applyMavlinkParams(tuningParameters().map(param => ({ ...param, sessionId: sid, elementCount: 99 })));
  expect(targets()[0]).toMatchObject({ family: 'hammer', features: ['parameters', 'logs'] });
});
