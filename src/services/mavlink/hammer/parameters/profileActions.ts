import type { VehicleAddress } from '../../../../models/mavlink/vehicle';
import type { ParameterExportScope, ParameterProfile } from '../../../../models/mavlink/hammer/parameterProfile';
import { parameterSourceKey, type ParameterBatchProgress, type ParameterValue } from '../../../../models/parameters';
import { useSessionStore } from '../../../../store/useSessionStore';
import { saveParameterBatch } from '../../../SessionBridge';
import { parameterLinkBusy } from '../../parameters/requests';
import { hammerParameterWireValue } from '../../parameters/valueDraft';
import { createParameterProfile, parseParameterProfile, planProfileRestore } from './profile';

export const PROFILE_BATCH_PREFIX = 'parameter-profile:';
export interface ProfileDeviceContext {
  sessionId: string;
  generation: number;
  target: VehicleAddress;
  peerConnectedAtMs?: number;
}

export function profileConnectionCurrent(context: ProfileDeviceContext): boolean {
  const state = useSessionStore.getState();
  const { sessionId, generation, target } = context;
  const config = state.sessionsById[sessionId];
  if (!config || config.parser.id !== 'mavlink' || config.transport.kind === 'file'
    || state.sessionStatusById[sessionId] !== 'connected'
    || (state.sessionGenerationById[sessionId] ?? 0) !== generation) return false;
  if ((config.transport.kind === 'tcp-server' || config.transport.kind === 'udp') && !target.peerId) return false;
  if (!target.peerId) return true;
  const peer = state.peersBySession[sessionId]?.find(peer => peer.peerId === target.peerId);
  return Boolean(peer?.connected && peer.connectedAtMs === context.peerConnectedAtMs);
}

export function readProfileDevice(context: ProfileDeviceContext) {
  if (!profileConnectionCurrent(context)) throw new Error('Device connection changed. Read the device and load the file again.');
  const state = useSessionStore.getState();
  const { sessionId, target } = context;
  if (parameterLinkBusy(state, sessionId, target.peerId)) throw new Error('Wait for the current parameter operation to finish.');
  const key = parameterSourceKey(target);
  const activity = state.parameterActivityBySession[sessionId]?.[key];
  const params = Object.values(state.mavlinkParamsBySession[sessionId] ?? {}).filter(param => parameterSourceKey(param) === key);
  if (!activity || activity.protocol !== 'hammer' || !['ready', 'saved', 'storage-error'].includes(activity.state)
    || params.length !== activity.total || params.some(param => param.protocol !== 'hammer' || param.paramCount !== activity.total)) {
    throw new Error('Refresh to read the complete Hammer parameter list first.');
  }
  return { params, metadataHash: state.parameterDefinitionsBySession[sessionId]?.[key]?.metadataHash ?? null };
}

export interface ParameterProfileSnapshot {
  profile: ParameterProfile;
  defaults: ReadonlyMap<string, ParameterValue>;
}

export function captureParameterProfile(
  context: ProfileDeviceContext,
  scope: ParameterExportScope = 'differences',
): ParameterProfileSnapshot {
  const { params, metadataHash } = readProfileDevice(context);
  return {
    profile: createParameterProfile(params, metadataHash, scope),
    defaults: new Map(params.map(param => [param.name, hammerParameterWireValue(param.metadata?.defaultValue ?? null)])),
  };
}

export async function applyParameterProfile(context: ProfileDeviceContext, profile: ParameterProfile, selectedNames: ReadonlySet<string>): Promise<void> {
  const { params, metadataHash } = readProfileDevice(context);
  // Revalidate at the action boundary; only the explicit selection may enter the batch.
  const checked = parseParameterProfile(JSON.stringify(profile));
  const selected = checked.parameters.filter(entry => selectedNames.has(entry.name));
  if (selected.length !== selectedNames.size) throw new Error('The selection contains parameters outside this file.');
  const plan = planProfileRestore({ ...checked, parameters: selected }, params);
  if (plan.issues.length) throw new Error(plan.issues.join('\n'));
  if (!plan.writes.length) throw new Error('Select at least one writable parameter.');
  const { sessionId, target } = context;
  const key = parameterSourceKey(target);
  const heartbeat = useSessionStore.getState().mavlinkProtocolStatsBySession[sessionId]?.sources[key]?.heartbeat;
  if (!heartbeat || heartbeat.baseMode == null || heartbeat.armed || Date.now() - heartbeat.lastSeenMs >= 3000) {
    throw new Error('A fresh disarmed heartbeat is required to apply parameters.');
  }
  const batchId = `${PROFILE_BATCH_PREFIX}${crypto.randomUUID()}`;
  const started: ParameterBatchProgress = {
    sessionId, peerId: target.peerId, systemId: target.systemId, componentId: target.componentId,
    batchId, state: 'checking', timestampMs: Date.now(),
    items: plan.writes.map(write => ({ parameterId: write.parameterId, name: write.name, value: write.value, state: 'pending' })),
  };
  useSessionStore.getState().applyParameterBatches([started]);
  try {
    await saveParameterBatch(sessionId, target, batchId,
      plan.writes.map(write => ({ parameterId: write.parameterId, value: write.current })),
      plan.writes.map(write => ({ parameterId: write.parameterId, value: write.value })), metadataHash ?? undefined);
  } catch (error) {
    const state = useSessionStore.getState();
    const current = state.parameterBatchesBySession[sessionId]?.[key];
    if (profileConnectionCurrent(context) && current?.batchId === batchId && current.state === 'checking') {
      state.applyParameterBatches([{ ...started, state: 'failed', timestampMs: Date.now(), message: String(error) }]);
    }
  }
}
