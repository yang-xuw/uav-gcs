import { useCallback, useEffect, useMemo, useState } from 'react';
import { parameterSourceKey, type ParameterActivity, type ParameterBatchProgress, type ParameterDefinitions } from '../../../../../models/parameters';
import { parameterLinkBusy, requestParameters, type ParameterProtocolChoice } from '../../../../../services/mavlink/parameters/requests';
import { EMPTY_MAVLINK_PARAMS, EMPTY_PENDING_MAVLINK_PARAM_WRITES } from '../../../../../store/session/defaults';
import type { VehicleFamily } from '../../../../../models/mavlink/vehicle';
import { filterMavlinkParamsByPeer } from '../../../../../store/session/peerFilters';
import { useSessionStore } from '../../../../../store/useSessionStore';
import { useVehicleTargets } from '../../useVehicleTargets';

const EMPTY_ACTIVITY: Record<string, ParameterActivity> = {};
const EMPTY_BATCHES: Record<string, ParameterBatchProgress> = {};
const EMPTY_DEFINITIONS: Record<string, ParameterDefinitions> = {};
export type ParameterDevice = ReturnType<typeof useParameterDevice>;

export function useParameterDevice(sessionId: string, options: { family?: VehicleFamily; protocol?: ParameterProtocolChoice; sourceKey?: string; } = {}) {
  const peer = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const live = useSessionStore(state => state.sessionStatusById[sessionId] === 'connected');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const raw = useSessionStore(state => state.mavlinkParamsBySession[sessionId] ?? EMPTY_MAVLINK_PARAMS);
  const targets = useVehicleTargets(sessionId);
  const activities = useSessionStore(state => state.parameterActivityBySession[sessionId] ?? EMPTY_ACTIVITY);
  const batches = useSessionStore(state => state.parameterBatchesBySession[sessionId] ?? EMPTY_BATCHES);
  const definitionsByTarget = useSessionStore(state => state.parameterDefinitionsBySession[sessionId] ?? EMPTY_DEFINITIONS);
  const writes = useSessionStore(state => state.pendingMavlinkParamWritesBySession[sessionId] ?? EMPTY_PENDING_MAVLINK_PARAM_WRITES);
  const [sourceChoice, setSourceChoice] = useState('');
  const [protocol, setProtocol] = useState<ParameterProtocolChoice>(options.protocol ?? 'auto');
  const all = useMemo(() => Object.values(filterMavlinkParamsByPeer(raw, peer)), [raw, peer]);
  const sources = useMemo(() => targets.filter(source => !options.family || source.family === options.family), [targets, options.family]);
  const source = sources.find(source => source.key === options.sourceKey) ?? sources.find(source => source.key === sourceChoice) ?? sources[0];
  const systemId = source?.systemId, componentId = source?.componentId, peerId = source?.peerId;
  const peerConnected = useSessionStore(state => !peerId || Boolean(state.peersBySession[sessionId]?.some(peer => peer.peerId === peerId && peer.connected)));
  const peerConnectedAtMs = useSessionStore(state => state.peersBySession[sessionId]?.find(peer => peer.peerId === peerId)?.connectedAtMs);
  const activity = source ? activities[source.key] : undefined, batch = source ? batches[source.key] : undefined;
  const definitions = source ? definitionsByTarget[source.key] : undefined;
  const params = useMemo(() => all.filter(param => parameterSourceKey(param) === source?.key).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [all, source?.key]);
  const loading = live && activity?.state === 'loading';
  const busy = useSessionStore(state => live && parameterLinkBusy(state, sessionId, peerId));
  const refresh = useCallback(async () => {
    if (systemId && componentId) await requestParameters(sessionId, { peerId, systemId, componentId }, protocol, 'refresh');
  }, [componentId, peerId, protocol, sessionId, systemId]);
  useEffect(() => {
    if (live && peerConnected && !busy && systemId && componentId) {
      void requestParameters(sessionId, { peerId, systemId, componentId }, protocol);
    }
  }, [activity, busy, componentId, generation, live, peerConnected, peerId, protocol, sessionId, systemId]);
  return { sessionId, generation, live, peerConnected, peerConnectedAtMs, source, sources, setSourceChoice, params, writes, activity, batch, definitions,
    loading, busy, protocol, setProtocol, refresh };
}
