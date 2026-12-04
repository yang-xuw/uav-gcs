import type { VehicleFeature } from '../../models/mavlink/vehicle';
import { parameterSourceKey } from '../../models/parameters';
import type { SessionState } from '../../store/session/types';
import { useSessionStore } from '../../store/useSessionStore';
import { vehicleTargets, type VehicleTarget } from '../mavlink/vehicleProfiles';
import { boundedPage } from './applicationArguments';
import type { AutomationArguments, AutomationTool } from './types';

export const sessionTargetProperties = {
  sessionId: { type: 'string', minLength: 1 },
  generation: { type: 'integer', minimum: 0 },
};
export const peerTargetProperties = {
  peerId: { type: 'string', minLength: 1 },
  peerConnectedAtMs: { type: 'integer', minimum: 0 },
};
export const deviceTargetProperties = {
  ...sessionTargetProperties,
  ...peerTargetProperties,
  systemId: { type: 'integer', minimum: 1, maximum: 255 },
  componentId: { type: 'integer', minimum: 1, maximum: 255 },
};
const requiredDeviceFields = ['sessionId', 'generation', 'systemId', 'componentId'];

export function toolSchema(properties: Record<string, unknown>, required: readonly string[] = []): AutomationTool['inputSchema'] {
  return { type: 'object', properties, required, additionalProperties: false };
}

export function deviceSchema(properties: Record<string, unknown> = {}, required: readonly string[] = []) {
  return toolSchema({ ...deviceTargetProperties, ...properties }, [...requiredDeviceFields, ...required]);
}

export interface LiveSessionIdentity {
  sessionId: string;
  generation: number;
}

export interface LivePeerIdentity extends LiveSessionIdentity {
  peerId?: string;
  peerConnectedAtMs?: number;
}

export interface DeviceIdentity extends LivePeerIdentity {
  systemId: number;
  componentId: number;
}

export function stringInput(value: unknown, label: string, maxLength = 1024): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength || value.includes('\0')) {
    throw new Error(`Provide a valid ${label}.`);
  }
  return value;
}

export function integerInput(value: unknown, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

export function liveSessionIdentity(args: AutomationArguments): LiveSessionIdentity {
  return {
    sessionId: stringInput(args.sessionId, 'sessionId'),
    generation: integerInput(args.generation, 'generation', 0),
  };
}

export function livePeerIdentity(args: AutomationArguments): LivePeerIdentity {
  const peerId = args.peerId === undefined ? undefined : stringInput(args.peerId, 'peerId');
  if (peerId === undefined && args.peerConnectedAtMs !== undefined) throw new Error('Provide peerId with peerConnectedAtMs.');
  return {
    ...liveSessionIdentity(args),
    ...(peerId === undefined ? {} : {
      peerId, peerConnectedAtMs: integerInput(args.peerConnectedAtMs, 'peerConnectedAtMs', 0),
    }),
  };
}

export function deviceIdentity(args: AutomationArguments): DeviceIdentity {
  return {
    ...livePeerIdentity(args),
    systemId: integerInput(args.systemId, 'systemId', 1, 255),
    componentId: integerInput(args.componentId, 'componentId', 1, 255),
  };
}

export function requireLiveSession(identity: LiveSessionIdentity, state = useSessionStore.getState()) {
  const config = Object.hasOwn(state.sessionsById, identity.sessionId) ? state.sessionsById[identity.sessionId] : undefined;
  if (!config || config.transport.kind === 'file' || state.sessionStatusById[identity.sessionId] !== 'connected'
    || state.sessionGenerationById[identity.sessionId] !== identity.generation) {
    throw new Error('The live connection changed or disconnected.');
  }
  return config;
}

export function sessionVehicleTargets(state: SessionState, sessionId: string): VehicleTarget[] {
  return vehicleTargets(
    state.mavlinkProtocolStatsBySession[sessionId]?.sources ?? {},
    state.mavlinkParamsBySession[sessionId] ?? {},
    state.hammerDevicesBySession[sessionId] ?? {},
    null,
  );
}

export function requireLivePeer(identity: LivePeerIdentity, state = useSessionStore.getState()) {
  const config = requireLiveSession(identity, state);
  if (identity.peerId) {
    const peer = state.peersBySession[identity.sessionId]?.find(candidate => candidate.peerId === identity.peerId);
    if (!peer?.connected || peer.connectedAtMs !== identity.peerConnectedAtMs) throw new Error('The device peer changed or disconnected.');
  } else if (config.transport.kind === 'tcp-server' || config.transport.kind === 'udp') {
    throw new Error('Select an explicit connected peer.');
  }
  return config;
}

export function requireMavlinkConnection(identity: DeviceIdentity, state = useSessionStore.getState()) {
  if (requireLivePeer(identity, state).parser.id !== 'mavlink') throw new Error('Select a live MAVLink connection.');
}

export function requireDevice(identity: DeviceIdentity, state = useSessionStore.getState(), feature?: VehicleFeature): VehicleTarget {
  requireMavlinkConnection(identity, state);
  const device = sessionVehicleTargets(state, identity.sessionId).find(candidate => candidate.key === parameterSourceKey(identity));
  if (!device) throw new Error('The requested MAVLink device is unavailable.');
  if (feature && !device.features.includes(feature)) throw new Error(`The selected device does not advertise ${feature} support.`);
  return device;
}

export function requireDeviceHeartbeat(identity: DeviceIdentity, disarmed: boolean) {
  const { heartbeat } = requireDevice(identity);
  if (!heartbeat || heartbeat.baseMode == null || Date.now() - heartbeat.lastSeenMs >= 3000
    || disarmed && heartbeat.armed) {
    throw new Error(disarmed ? 'A fresh disarmed heartbeat is required.' : 'A fresh vehicle heartbeat is required.');
  }
}

export function pageInputs(args: AutomationArguments, max = 100) {
  return {
    offset: integerInput(args.offset ?? 0, 'offset', 0),
    limit: integerInput(args.limit ?? Math.min(50, max), 'limit', 1, max),
  };
}

export const pagingProperties = {
  offset: { type: 'integer', minimum: 0, default: 0 },
  limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
};

export function pageOf<T>(items: readonly T[], offset: number, limit: number) {
  const page = boundedPage(items, { offset, limit }, item => item);
  return { total: items.length, offset: page.offset, items: page.items, nextOffset: page.nextOffset };
}
