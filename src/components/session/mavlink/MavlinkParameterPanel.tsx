import { RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EMPTY_PX4_PARAMETER_METADATA_PACKS, getPx4ParameterMetadataPack, loadPx4ParameterMetadataPacks, selectPx4ParameterMetadataPackAutomatically,
  type Px4ParameterMetadataPack } from '../../../data/px4ParameterMetadata';
import type { ParameterActivity, ParameterMetadata, ParameterValue } from '../../../models/parameters';
import type { MavlinkParameterValue } from '../../../models/session';
import { cancelMavlinkParameterRefresh, refreshMavlinkParams, setMavlinkParam } from '../../../services/SessionBridge';
import { EMPTY_MAVLINK_AUTOPILOT_VERSIONS, EMPTY_MAVLINK_PARAMS, EMPTY_MAVLINK_PROTOCOL_STATS, EMPTY_PENDING_MAVLINK_PARAM_WRITES } from '../../../store/session/defaults';
import { mavlinkParamKey } from '../../../store/session/mavlinkStats';
import { formatMavlinkParamValue, mavlinkParamValuesClose } from '../../../store/session/parameterSlice';
import { filterMavlinkParamsByPeer } from '../../../store/session/peerFilters';
import { useSessionStore } from '../../../store/useSessionStore';
import VirtualParameterList from './VirtualParameterList';
import ParameterDetail from './parameters/ParameterDetail';
import ParameterGroups from './parameters/ParameterGroups';
import ParameterOptions, { type ProtocolChoice } from './parameters/ParameterOptions';
import { displayParameterValue, matchesParameter, parameterGroupParts, parameterGroups } from './parameters/parameterModel';
import './parameters/ParameterPanel.css';

const EMPTY_ACTIVITY: Record<string, ParameterActivity> = {};
const EMPTY_META: ParameterMetadata = {};
const sourceKey = (source: { peerId?: string; systemId: number; componentId: number }) => `${source.peerId ?? 'local'}:${source.systemId}/${source.componentId}`;
interface Source { key: string; systemId: number; componentId: number; peerId?: string; label: string; px4: boolean }

export default function MavlinkParameterPanel({ sessionId }: { sessionId: string }) {
  const peer = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  return <ParameterPanel key={`${sessionId}:${peer ?? 'all'}`} sessionId={sessionId} peer={peer} />;
}

function ParameterPanel({ sessionId, peer }: { sessionId: string; peer: string | null }) {
  const live = useSessionStore(state => state.sessionStatusById[sessionId] === 'connected');
  const raw = useSessionStore(state => state.mavlinkParamsBySession[sessionId] ?? EMPTY_MAVLINK_PARAMS);
  const versions = useSessionStore(state => state.mavlinkAutopilotVersionsBySession[sessionId] ?? EMPTY_MAVLINK_AUTOPILOT_VERSIONS);
  const stats = useSessionStore(state => state.mavlinkProtocolStatsBySession[sessionId] ?? EMPTY_MAVLINK_PROTOCOL_STATS);
  const activities = useSessionStore(state => state.parameterActivityBySession[sessionId] ?? EMPTY_ACTIVITY);
  const writes = useSessionStore(state => state.pendingMavlinkParamWritesBySession[sessionId] ?? EMPTY_PENDING_MAVLINK_PARAM_WRITES);
  const [sourceChoice, setSourceChoice] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [protocol, setProtocol] = useState<ProtocolChoice>('auto');
  const [requesting, setRequesting] = useState(false);
  const [packId, setPackId] = useState('auto');
  const [packs, setPacks] = useState<Px4ParameterMetadataPack[]>(EMPTY_PX4_PARAMETER_METADATA_PACKS);
  const all = useMemo(() => Object.values(filterMavlinkParamsByPeer(raw, peer)), [raw, peer]);
  const sources = useMemo(() => {
    const sources = new Map<string, Source>();
    for (const source of Object.values(stats.sources)) {
      if (peer && source.peerId !== peer || !source.heartbeat || !source.systemId || !source.componentId
        || source.heartbeat.vehicleType?.includes('GCS')) continue;
      const key = sourceKey(source), px4 = source.heartbeat.autopilot?.includes('PX4') ?? false;
      sources.set(key, { key, systemId: source.systemId, componentId: source.componentId, peerId: source.peerId, px4,
        label: `${px4 ? 'PX4 · ' : ''}${source.systemId}/${source.componentId}${source.peerAddr ? ` · ${source.peerAddr}` : ''}` });
    }
    for (const param of all) {
      const key = sourceKey(param);
      if (!sources.has(key)) sources.set(key, { key, systemId: param.systemId, componentId: param.componentId, peerId: param.peerId, label: `${param.systemId}/${param.componentId}${param.peerAddr ? ` · ${param.peerAddr}` : ''}`, px4: false });
    }
    return [...sources.values()].sort((a, b) => Number(b.px4) - Number(a.px4) || a.label.localeCompare(b.label));
  }, [all, peer, stats.sources]);
  const source = sources.find(source => source.key === sourceChoice) ?? sources[0];
  const activity = source ? activities[source.key] : undefined;
  const params = useMemo(() => all.filter(param => sourceKey(param) === source?.key).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })), [all, source?.key]);
  const needsMetadata = Boolean(source?.px4 || params.some(param => param.protocol !== 'hammer'));
  useEffect(() => {
    if (!needsMetadata) return;
    let disposed = false;
    void loadPx4ParameterMetadataPacks().then(packs => { if (!disposed) setPacks(packs); }).catch(error => {
      if (!disposed) useSessionStore.getState().setSessionWorkspaceError(sessionId, `PX4 metadata: ${String(error)}`);
    });
    return () => { disposed = true; };
  }, [needsMetadata, sessionId]);
  const firmware = Object.values(versions).filter(version => sourceKey(version) === source?.key && version.major > 0)
    .sort((a, b) => b.timestampMs - a.timestampMs)[0];
  const auto = useMemo(() => selectPx4ParameterMetadataPackAutomatically(params.filter(param => param.protocol !== 'hammer').map(param => param.name), firmware, packs), [params, firmware, packs]);
  const pack = packId === 'auto' ? auto.pack : getPx4ParameterMetadataPack(packId, packs) ?? auto.pack;
  const metadata = useMemo(() => Object.fromEntries(params.map(param => [param.name, param.protocol === 'hammer' ? param.metadata ?? EMPTY_META : { ...pack.params[param.name], ...param.metadata }])), [params, pack]);
  const meta = useCallback((param: MavlinkParameterValue): ParameterMetadata => param.protocol === 'hammer' ? param.metadata ?? EMPTY_META : metadata[param.name] ?? EMPTY_META, [metadata]);
  const searched = useMemo(() => params.filter(param => matchesParameter(param, meta(param), query.trim().toLowerCase())), [params, meta, query]);
  const groups = useMemo(() => parameterGroups(searched, meta), [searched, meta]);
  const filtered = useMemo(() => searched.filter(param => { const path = parameterGroupParts(param, meta(param)).join('/'); return !group || path === group || path.startsWith(`${group}/`); }), [searched, meta, group]);
  const grouped = useMemo(() => {
    const grouped = new Map<string, MavlinkParameterValue[]>();
    for (const param of filtered) { const path = parameterGroupParts(param, meta(param)).join(' / '); const list = grouped.get(path); if (list) list.push(param); else grouped.set(path, [param]); }
    return [...grouped].map(([group, params]) => ({ group, params }));
  }, [filtered, meta]);
  const selected = params.find(param => mavlinkParamKey(param) === selectedKey) ?? (selectedKey === null ? filtered[0] : undefined);
  const loading = live && activity?.state === 'loading';
  const busy = requesting || live && Object.values(activities).some(activity => activity.peerId === source?.peerId && ['loading', 'writing'].includes(activity.state));
  const total = activity?.total ?? params.reduce((total, param) => Math.max(total, param.paramCount), 0);
  const received = loading ? activity.received : params.filter(param => param.value !== null || param.readError).length;
  const progress = total > 0 ? Math.min(100, received / total * 100) : 0;
  const error = (message: string | null) => useSessionStore.getState().setSessionWorkspaceError(sessionId, message);
  const refresh = async () => {
    if (!source) return;
    setRequesting(true); error(null);
    useSessionStore.getState().clearMavlinkParams(sessionId, source.peerId ?? null, source);
    try { await refreshMavlinkParams(sessionId, source.peerId, { systemId: source.systemId, componentId: source.componentId, protocol }); }
    catch (failure) { error(`Parameter refresh failed: ${String(failure)}`); }
    finally { setRequesting(false); }
  };
  const save = async (param: MavlinkParameterValue, value: ParameterValue): Promise<boolean> => {
    if (param.protocol !== 'hammer' && mavlinkParamValuesClose(value, param.value)) return true;
    const requestId = crypto.randomUUID(), key = mavlinkParamKey(param);
    error(null);
    useSessionStore.getState().trackMavlinkParameterWrite(sessionId, key, { requestId, name: param.name, value, baselineTimestampMs: param.timestampMs, protocol: param.protocol });
    try {
      await setMavlinkParam(sessionId, { name: param.name, value, paramType: param.paramType, systemId: param.systemId, componentId: param.componentId,
        protocol: param.protocol, parameterId: param.parameterId, requestId }, param.peerId);
      return true;
    } catch (failure) {
      useSessionStore.setState(state => {
        const pending = { ...state.pendingMavlinkParamWritesBySession[sessionId] }; delete pending[key];
        return { pendingMavlinkParamWritesBySession: { ...state.pendingMavlinkParamWritesBySession, [sessionId]: pending } };
      });
      error(`Parameter write failed: ${String(failure)}`); return false;
    }
  };
  const metadataStatus = firmware ? `PX4 v${firmware.major}.${firmware.minor}.${firmware.patch} · ${pack.label}${auto.reason === 'parameter-match' ? ' (fallback)' : ''}`
    : activity?.protocol === 'hammer' || params[0]?.protocol === 'hammer' ? 'Metadata supplied by the device' : pack.label;
  return <div className="parameter-workspace flex h-full min-h-0 flex-col bg-slate-950 text-slate-200">
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-800 px-4 py-3">
      <SlidersHorizontal size={16} className="text-emerald-400" /><h3 className="text-sm font-medium">Parameters</h3>
      <span className="font-mono text-xs tabular-nums text-slate-500">{received.toLocaleString()}{total > 0 ? ` / ${total.toLocaleString()}` : ''}</span>
      {activity && <span title={activity.message ?? undefined} className={`rounded px-1.5 py-0.5 text-2xs ${['error', 'storage-error', 'unconfirmed'].includes(activity.state) ? 'bg-amber-500/10 text-amber-400' : 'bg-slate-800 text-slate-400'}`}>
        {loading ? 'Downloading…' : activity.protocol === 'hammer' ? 'Hammer' : 'MAVLink'}</span>}
      <div className="flex-1" />
      {sources.length > 1 && <select aria-label="Parameter device" value={source?.key ?? ''} onChange={event => { setSourceChoice(event.target.value); setGroup(''); setSelectedKey(null); }} className="h-8 max-w-60 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-300">{sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
      <div className="relative min-w-40 max-w-72 flex-1"><Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-500" /><input aria-label="Search parameters" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search parameters…" className="h-8 w-full rounded-md border border-slate-700 bg-slate-900 pl-8 pr-2 text-xs outline-none focus:border-emerald-600" /></div>
      <button type="button" title={!live ? 'Connect to read parameters' : !source ? 'Waiting for HEARTBEAT' : 'Request parameters'} disabled={!live || !source || busy} onClick={() => void refresh()} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:border-emerald-700 disabled:opacity-40"><RefreshCw size={13} className={loading || requesting ? 'animate-spin' : ''} />Refresh</button>
      <ParameterOptions protocol={protocol} onProtocol={setProtocol} packs={params[0]?.protocol === 'hammer' ? [] : packs} metadataPack={packId} onMetadataPack={setPackId} status={metadataStatus} busy={busy}
        onStop={() => { void cancelMavlinkParameterRefresh(sessionId, source?.peerId).catch(failure => error(String(failure))); }} />
    </div>
    {loading && <div role="progressbar" aria-label="Parameter download" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-0.5 shrink-0 bg-slate-900"><div className="h-full bg-emerald-500 transition-[width]" style={{ width: `${progress}%` }} /></div>}
    <div className="parameter-body min-h-0 flex-1">
      <ParameterGroups groups={groups} selected={group} total={searched.length} onSelect={path => { setGroup(path); setSelectedKey(null); }} />
      <div className={`parameter-main min-h-0 min-w-0 ${selected ? 'has-detail' : ''}`}>
        {filtered.length > 0 ? <VirtualParameterList groups={grouped} metadata={metadata} editingKey={selected ? mavlinkParamKey(selected) : null} resetKey={`${query}:${group}:${source?.key}`}
          renderParameter={param => {
            const key = mavlinkParamKey(param), details = meta(param), summary = details.summary ?? details.description?.split('\n')[0];
            return <button type="button" onClick={() => setSelectedKey(key)} aria-pressed={selected && mavlinkParamKey(selected) === key} title={param.name}
              className={`parameter-columns h-full w-full px-3 text-left text-xs transition-colors ${selected && mavlinkParamKey(selected) === key ? 'bg-emerald-500/10' : 'hover:bg-slate-900/70'}`}>
              <span className="min-w-0"><span className="block truncate font-mono text-slate-200">{param.name}</span>{summary && <span className="mt-0.5 block truncate text-2xs text-slate-500">{summary}</span>}</span>
              <span className={`truncate font-mono tabular-nums ${writes[key] ? 'text-amber-300' : param.readError ? 'text-slate-500' : 'text-cyan-300'}`} title={formatMavlinkParamValue(param.value)}>{displayParameterValue(param, details)}</span>
              <span className="truncate text-2xs text-slate-500">{details.unit}</span>
            </button>;
          }} /> : <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-slate-500">{query || group ? 'No matching parameters.' : loading ? 'Reading parameter directory…' : !live ? 'Connect a MAVLink device to read parameters.' : activity?.state === 'ready' && total === 0 ? 'The device has no parameters.' : 'Refresh to read the device parameters.'}</div>}
        {selected && <ParameterDetail key={mavlinkParamKey(selected)} param={selected} metadata={meta(selected)} disabled={!live || Boolean(busy)} pending={Boolean(writes[mavlinkParamKey(selected)])} activity={activity} onClose={() => setSelectedKey('')} onSave={value => save(selected, value)} />}
      </div>
    </div>
  </div>;
}
