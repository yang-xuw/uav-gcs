import type { VehicleAddress } from '../../../models/mavlink/vehicle';
import { parameterBatchActive, parameterSourceKey, type ParameterActivity, type ParameterProtocol } from '../../../models/parameters';
import type { SessionState } from '../../../store/session/types';
import { useSessionStore } from '../../../store/useSessionStore';
import { refreshMavlinkParams } from '../../SessionBridge';
import { isPx4Autopilot } from '../px4/profile';

export type ParameterProtocolChoice = 'auto' | ParameterProtocol;

export function parameterLinkBusy(state: SessionState, sessionId: string, peerId?: string): boolean {
  return Object.values(state.parameterActivityBySession[sessionId] ?? {}).some(activity =>
    activity.peerId === peerId && (activity.state === 'loading' || activity.state === 'writing'))
    || Object.values(state.parameterBatchesBySession[sessionId] ?? {}).some(batch =>
      batch.peerId === peerId && parameterBatchActive(batch))
    || Object.keys(state.pendingMavlinkParamWritesBySession[sessionId] ?? {}).some(key => key.startsWith(`${peerId ?? 'local'}:`));
}

export async function requestParameters(
  sessionId: string,
  target: VehicleAddress & { peerConnectedAtMs?: number; },
  protocol: ParameterProtocolChoice = 'auto',
  mode: 'ensure' | 'refresh' = 'ensure',
  expectedGeneration?: number,
): Promise<void> {
  const state = useSessionStore.getState();
  const config = state.sessionsById[sessionId];
  const generation = state.sessionGenerationById[sessionId] ?? 0;
  if (!config || config.parser.id !== 'mavlink' || config.transport.kind === 'file'
    || state.sessionStatusById[sessionId] !== 'connected' || !target.systemId || !target.componentId
    || expectedGeneration !== undefined && generation !== expectedGeneration) return;
  if (target.peerId && !state.peersBySession[sessionId]?.some(peer => peer.peerId === target.peerId && peer.connected)) return;
  if ((config.transport.kind === 'tcp-server' || config.transport.kind === 'udp') && !target.peerId) return;

  const key = parameterSourceKey(target);
  const activity = state.parameterActivityBySession[sessionId]?.[key];
  // A failed or cancelled initial read also counts as attempted; Refresh is explicit.
  if (mode === 'ensure' && activity && (protocol === 'auto' || activity.protocol === protocol)) return;
  if (parameterLinkBusy(state, sessionId, target.peerId)) return;

  const heartbeat = state.mavlinkProtocolStatsBySession[sessionId]?.sources[key]?.heartbeat;
  const requestId = crypto.randomUUID();
  const started: ParameterActivity = {
    sessionId, peerId: target.peerId, systemId: target.systemId, componentId: target.componentId,
    protocol: protocol === 'auto' ? isPx4Autopilot(heartbeat?.autopilot) ? 'standard' : 'hammer' : protocol,
    state: 'loading', received: 0, total: 0, requestId, timestampMs: Date.now(),
  };
  if (mode === 'refresh') state.setSessionWorkspaceError(sessionId, null);
  state.applyParameterActivity([started]);
  state.clearMavlinkParams(sessionId, target.peerId ?? null, target);
  try {
    const address = { systemId: target.systemId, componentId: target.componentId, protocol, requestId,
      ...(target.peerConnectedAtMs === undefined ? {} : { peerConnectedAtMs: target.peerConnectedAtMs }) };
    if (expectedGeneration === undefined) await refreshMavlinkParams(sessionId, target.peerId, address);
    else await refreshMavlinkParams(sessionId, target.peerId, address, generation);
  } catch (failure) {
    const current = useSessionStore.getState();
    if (current.sessionStatusById[sessionId] !== 'connected'
      || (current.sessionGenerationById[sessionId] ?? 0) !== generation
      || current.parameterActivityBySession[sessionId]?.[key]?.requestId !== started.requestId) return;
    const message = `Parameter refresh failed: ${String(failure)}`;
    current.applyParameterActivity([{ ...started, state: 'error', message, timestampMs: Date.now() }]);
  }
}

/** Runs at application scope, independently of the selected workspace or panel. */
export function startAutomaticParameterReads(): () => void {
  let disposed = false;
  let scheduled = false;
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (disposed) return;
      const state = useSessionStore.getState();
      for (const [id, config] of Object.entries(state.sessionsById)) {
        if (config.parser.id !== 'mavlink' || config.transport.kind === 'file' || state.sessionStatusById[id] !== 'connected') continue;
        for (const source of Object.values(state.mavlinkProtocolStatsBySession[id]?.sources ?? {})) {
          const heartbeat = source.heartbeat;
          if (!heartbeat || ['MAV_TYPE_GCS', '6'].includes(heartbeat.vehicleType ?? '')) continue;
          void requestParameters(id, source);
        }
      }
    });
  };
  const unsubscribe = useSessionStore.subscribe((state, previous) => {
    if (state.sessionsById !== previous.sessionsById || state.sessionStatusById !== previous.sessionStatusById
      || state.sessionGenerationById !== previous.sessionGenerationById || state.peersBySession !== previous.peersBySession
      || state.mavlinkProtocolStatsBySession !== previous.mavlinkProtocolStatsBySession
      || state.parameterActivityBySession !== previous.parameterActivityBySession
      || state.parameterBatchesBySession !== previous.parameterBatchesBySession
      || state.pendingMavlinkParamWritesBySession !== previous.pendingMavlinkParamWritesBySession) schedule();
  });
  schedule();
  return () => { disposed = true; unsubscribe(); };
}
