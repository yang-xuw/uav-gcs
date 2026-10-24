import { RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EMPTY_PX4_PARAMETER_METADATA_PACKS, getPx4ParameterMetadataPack, loadPx4ParameterMetadataPacks, selectPx4ParameterMetadataPackAutomatically,
  type Px4ParameterMetadataPack } from '../../../data/px4ParameterMetadata';
import { parameterSourceKey as sourceKey, type ParameterMetadata, type ParameterValue } from '../../../models/parameters';
import type { MavlinkParameterValue } from '../../../models/session';
import { cancelMavlinkParameterRefresh, setMavlinkParam } from '../../../services/SessionBridge';
import { EMPTY_MAVLINK_AUTOPILOT_VERSIONS } from '../../../store/session/defaults';
import { mavlinkParamKey } from '../../../store/session/mavlinkStats';
import { formatMavlinkParamValue, mavlinkParamValuesClose } from '../../../store/session/parameterSlice';
import { useSessionStore } from '../../../store/useSessionStore';
import VirtualParameterList from './VirtualParameterList';
import ParameterDetail from './parameters/ParameterDetail';
import ParameterGroups from './parameters/ParameterGroups';
import ParameterOptions from './parameters/ParameterOptions';
import { useParameterDevice } from './parameters/useParameterDevice';
import { displayParameterValue, matchesParameter, parameterGroupParts, parameterGroups } from './parameters/parameterModel';
import './parameters/ParameterPanel.css';

const EMPTY_META: ParameterMetadata = {};
export default function MavlinkParameterPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  const { live, peerConnected, source, sources, setSourceChoice, params, writes, activity, loading, busy, requesting, protocol, setProtocol, refresh } = device;
  const versions = useSessionStore(state => state.mavlinkAutopilotVersionsBySession[sessionId] ?? EMPTY_MAVLINK_AUTOPILOT_VERSIONS);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [packId, setPackId] = useState('auto');
  const [packs, setPacks] = useState<Px4ParameterMetadataPack[]>(EMPTY_PX4_PARAMETER_METADATA_PACKS);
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
  const total = activity?.total ?? params.reduce((total, param) => Math.max(total, param.paramCount), 0);
  const received = loading ? activity?.received ?? 0 : params.filter(param => param.value !== null || param.readError).length;
  const transfer = loading ? activity?.transfer : undefined;
  const downloadLabel = transfer?.phase === 'metadata' ? 'Reading definitions…'
    : transfer?.phase === 'values' ? 'Reading values…' : 'Downloading…';
  const progress = transfer ? (transfer.totalBytes > 0 ? Math.min(100, transfer.receivedBytes / transfer.totalBytes * 100) : 0)
    : total > 0 ? Math.min(100, received / total * 100) : 0;
  const error = (message: string | null) => useSessionStore.getState().setSessionWorkspaceError(sessionId, message);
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
        {loading ? downloadLabel : activity.protocol === 'hammer' ? 'Hammer' : 'MAVLink'}</span>}
      <div className="flex-1" />
      {sources.length > 1 && <select aria-label="Parameter device" value={source?.key ?? ''} onChange={event => { setSourceChoice(event.target.value); setGroup(''); setSelectedKey(null); }} className="h-8 max-w-60 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-300">{sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
      <div className="relative min-w-40 max-w-72 flex-1"><Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-500" /><input aria-label="Search parameters" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search parameters…" className="h-8 w-full rounded-md border border-slate-700 bg-slate-900 pl-8 pr-2 text-xs outline-none focus:border-emerald-600" /></div>
      <button type="button" title={!live || !peerConnected ? 'Connect to read parameters' : !source ? 'Waiting for HEARTBEAT' : 'Request parameters'} disabled={!live || !peerConnected || !source || busy} onClick={() => void refresh()} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:border-emerald-700 disabled:opacity-40"><RefreshCw size={13} className={loading || requesting ? 'animate-spin' : ''} />Refresh</button>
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
