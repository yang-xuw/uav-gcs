import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parameterBatchActive, parameterSourceKey, type ParameterActivity, type ParameterBatchProgress, type ParameterDefinitions } from '../../../../models/parameters';
import { refreshMavlinkParams } from '../../../../services/SessionBridge';
import { EMPTY_MAVLINK_PARAMS, EMPTY_MAVLINK_PROTOCOL_STATS, EMPTY_PENDING_MAVLINK_PARAM_WRITES } from '../../../../store/session/defaults';
import type { MavlinkHeartbeatSummary } from '../../../../store/session/mavlinkStats';
import { filterMavlinkParamsByPeer } from '../../../../store/session/peerFilters';
import { useSessionStore } from '../../../../store/useSessionStore';
import type { ProtocolChoice } from './ParameterOptions';

const EMPTY_ACTIVITY: Record<string, ParameterActivity> = {};
const EMPTY_BATCHES: Record<string, ParameterBatchProgress> = {};
const EMPTY_DEFINITIONS: Record<string, ParameterDefinitions> = {};
export interface ParameterDeviceSource {
  key: string; systemId: number; componentId: number; peerId?: string; label: string; px4: boolean;
  heartbeat?: MavlinkHeartbeatSummary;
}
export type ParameterDevice = ReturnType<typeof useParameterDevice>;

export function useParameterDevice(sessionId: string) {
  const peer = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const live = useSessionStore(state => state.sessionStatusById[sessionId] === 'connected');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const raw = useSessionStore(state => state.mavlinkParamsBySession[sessionId] ?? EMPTY_MAVLINK_PARAMS);
  const stats = useSessionStore(state => state.mavlinkProtocolStatsBySession[sessionId] ?? EMPTY_MAVLINK_PROTOCOL_STATS);
  const activities = useSessionStore(state => state.parameterActivityBySession[sessionId] ?? EMPTY_ACTIVITY);
  const batches = useSessionStore(state => state.parameterBatchesBySession[sessionId] ?? EMPTY_BATCHES);
  const definitionsByTarget = useSessionStore(state => state.parameterDefinitionsBySession[sessionId] ?? EMPTY_DEFINITIONS);
  const writes = useSessionStore(state => state.pendingMavlinkParamWritesBySession[sessionId] ?? EMPTY_PENDING_MAVLINK_PARAM_WRITES);
  const [sourceChoice, setSourceChoice] = useState('');
  const [protocol, setProtocol] = useState<ProtocolChoice>('auto');
  const [requesting, setRequesting] = useState(false);
  const attempted = useRef<string | null>(null), pending = useRef(false);
  const all = useMemo(() => Object.values(filterMavlinkParamsByPeer(raw, peer)), [raw, peer]);
  const sources = useMemo(() => {
    const found = new Map<string, ParameterDeviceSource>();
    for (const source of Object.values(stats.sources)) {
      if (peer && source.peerId !== peer || !source.heartbeat || !source.systemId || !source.componentId || source.heartbeat.vehicleType?.includes('GCS')) continue;
      const key = parameterSourceKey(source), px4 = source.heartbeat.autopilot?.includes('PX4') ?? false;
      found.set(key, { key, systemId: source.systemId, componentId: source.componentId, peerId: source.peerId, px4, heartbeat: source.heartbeat,
        label: `${px4 ? 'PX4 · ' : ''}${source.systemId}/${source.componentId}${source.peerAddr ? ` · ${source.peerAddr}` : ''}` });
    }
    for (const param of all) {
      const key = parameterSourceKey(param);
      if (!found.has(key)) found.set(key, { key, systemId: param.systemId, componentId: param.componentId, peerId: param.peerId,
        label: `${param.systemId}/${param.componentId}${param.peerAddr ? ` · ${param.peerAddr}` : ''}`, px4: false });
    }
    return [...found.values()].sort((a, b) => Number(b.px4) - Number(a.px4) || a.label.localeCompare(b.label));
  }, [all, peer, stats.sources]);
  const source = sources.find(source => source.key === sourceChoice) ?? sources[0];
  const systemId = source?.systemId, componentId = source?.componentId, peerId = source?.peerId;
  const peerConnected = useSessionStore(state => !peerId || Boolean(state.peersBySession[sessionId]?.some(peer => peer.peerId === peerId && peer.connected)));
  const scope = source ? `${generation}:${source.key}` : null;
  const requestProtocol = protocol === 'auto' ? (source?.px4 ? 'standard' : 'hammer') : protocol;
  const activity = source ? activities[source.key] : undefined, batch = source ? batches[source.key] : undefined;
  const definitions = source ? definitionsByTarget[source.key] : undefined;
  const params = useMemo(() => all.filter(param => parameterSourceKey(param) === source?.key).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [all, source?.key]);
  const loading = live && activity?.state === 'loading';
  const busy = requesting || live && (Object.values(activities).some(activity => activity.peerId === peerId && ['loading', 'writing'].includes(activity.state))
    || Object.values(batches).some(batch => batch.peerId === peerId && parameterBatchActive(batch))
    || Object.keys(writes).some(key => key.startsWith(`${peerId ?? 'local'}:`)));
  const refresh = useCallback(async () => {
    if (!live || !peerConnected || !systemId || !componentId || pending.current) return;
    pending.current = true; attempted.current = scope; setRequesting(true);
    const store = useSessionStore.getState();
    const started: ParameterActivity = { sessionId, peerId, systemId, componentId, protocol: requestProtocol,
      state: 'loading', received: 0, total: 0, requestId: crypto.randomUUID(), timestampMs: Date.now() };
    store.setSessionWorkspaceError(sessionId, null); store.applyParameterActivity([started]);
    store.clearMavlinkParams(sessionId, peerId ?? null, { systemId, componentId });
    try { await refreshMavlinkParams(sessionId, peerId, { systemId, componentId, protocol }); }
    catch (failure) {
      if ((useSessionStore.getState().sessionGenerationById[sessionId] ?? 0) === generation) {
        const message = `Parameter refresh failed: ${String(failure)}`;
        const current = useSessionStore.getState().parameterActivityBySession[sessionId]?.[parameterSourceKey(started)];
        if (current?.requestId === started.requestId) store.applyParameterActivity([{ ...started, state: 'error', message, timestampMs: Date.now() }]);
        store.setSessionWorkspaceError(sessionId, message);
      }
    } finally { pending.current = false; setRequesting(false); }
  }, [componentId, generation, live, peerConnected, peerId, protocol, requestProtocol, scope, sessionId, systemId]);
  useEffect(() => {
    if (!live || !peerConnected) { attempted.current = null; return; }
    if (!scope || attempted.current === scope) return;
    if (activity?.state === 'loading' || parameterBatchActive(batch)) { attempted.current = scope; return; }
    if (!busy) void refresh();
  }, [activity?.state, batch, busy, live, peerConnected, refresh, scope]);
  return { sessionId, generation, live, peerConnected, source, sources, setSourceChoice, params, writes, activity, batch, definitions,
    loading, busy, requesting, protocol, setProtocol, refresh };
}
