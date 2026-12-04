import { Search, SlidersHorizontal } from 'lucide-react';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { ParameterMetadata, ParameterRecord } from '../../../../../models/parameters';
import { formatMavlinkParamValue } from '../../../../../store/session/parameterSlice';
import VirtualParameterList from '../VirtualParameterList';
import ParameterGroups from './ParameterGroups';
import { displayParameterValue, matchesParameter, parameterGroupParts, parameterGroups } from './parameterModel';
import './ParameterPanel.css';

const EMPTY_META: ParameterMetadata = {};
const EMPTY_OVERRIDES: Record<string, ParameterMetadata> = {};
interface Props<T extends ParameterRecord> {
  params: T[];
  contextKey: string;
  getKey: (param: T) => string;
  metadataOverrides?: Record<string, ParameterMetadata>;
  summary?: ReactNode;
  sourceControls?: ReactNode;
  actions?: ReactNode;
  afterHeader?: ReactNode;
  emptyMessage: string;
  pending?: (param: T) => boolean;
  renderDetail: (param: T, metadata: ParameterMetadata, close: () => void) => ReactNode;
}

export default function ParameterWorkspace<T extends ParameterRecord>({ params, contextKey, getKey,
  metadataOverrides = EMPTY_OVERRIDES, summary, sourceControls, actions, afterHeader, emptyMessage, pending, renderDetail }: Props<T>) {
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<{ contextKey: string; group: string; key: string | null }>({ contextKey, group: '', key: null });
  if (selection.contextKey !== contextKey) setSelection({ contextKey, group: '', key: null });
  const { group, key: selectedKey } = selection;
  const metadata = useMemo(() => Object.fromEntries(params.map(param =>
    [param.name, { ...metadataOverrides[param.name], ...param.metadata }])), [params, metadataOverrides]);
  const meta = useCallback((param: ParameterRecord) => metadata[param.name] ?? EMPTY_META, [metadata]);
  const searched = useMemo(() => params.filter(param => matchesParameter(param, meta(param), query.trim().toLowerCase())), [params, meta, query]);
  const groups = useMemo(() => parameterGroups(searched, meta), [searched, meta]);
  const filtered = useMemo(() => searched.filter(param => {
    const path = parameterGroupParts(param, meta(param)).join('/');
    return !group || path === group || path.startsWith(`${group}/`);
  }), [searched, meta, group]);
  const selected = params.find(param => getKey(param) === selectedKey) ?? (selectedKey === null ? filtered[0] : undefined);

  return <div className="parameter-workspace flex h-full min-h-0 flex-col bg-slate-950 text-slate-200">
    <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-800 px-4 py-3">
      <SlidersHorizontal size={16} className="text-emerald-400" /><h3 className="text-sm font-medium">Parameters</h3>
      {summary}<div className="flex-1" />{sourceControls}
      <div className="relative min-w-40 max-w-72 flex-1"><Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-500" />
        <input aria-label="Search parameters" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search parameters…"
          className="h-8 w-full rounded-md border border-slate-700 bg-slate-900 pl-8 pr-2 text-xs outline-none focus:border-emerald-600" /></div>
      {actions}
    </div>
    {afterHeader}
    <div className="parameter-body min-h-0 flex-1">
      <ParameterGroups groups={groups} selected={group} total={searched.length} onSelect={group => setSelection({ contextKey, group, key: null })} />
      <div className={`parameter-main min-h-0 min-w-0 ${selected ? 'has-detail' : ''}`}>
        {filtered.length ? <VirtualParameterList params={filtered} metadata={metadata} editingKey={selected ? getKey(selected) : null}
          getKey={getKey} resetKey={`${query}:${group}:${contextKey}`} renderParameter={param => {
            const key = getKey(param), details = meta(param), summary = details.summary ?? details.description?.split('\n')[0];
            return <button type="button" onClick={() => setSelection({ contextKey, group, key })} aria-pressed={selected && getKey(selected) === key} title={param.name}
              className={`parameter-columns h-full w-full px-3 text-left text-xs transition-colors ${selected && getKey(selected) === key ? 'bg-emerald-500/10' : 'hover:bg-slate-900/70'}`}>
              <span className="min-w-0"><span className="block truncate font-mono text-slate-200">{param.name}</span>{summary && <span className="mt-0.5 block truncate text-2xs text-slate-500">{summary}</span>}</span>
              <span className={`truncate font-mono tabular-nums ${pending?.(param) ? 'text-amber-300' : param.readError ? 'text-slate-500' : 'text-cyan-300'}`} title={formatMavlinkParamValue(param.value)}>{displayParameterValue(param, details)}</span>
              <span className="truncate text-2xs text-slate-500">{details.unit}</span>
            </button>;
          }} /> : <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-slate-500">{query || group ? 'No matching parameters.' : emptyMessage}</div>}
        {selected && renderDetail(selected, meta(selected), () => setSelection({ contextKey, group, key: '' }))}
      </div>
    </div>
  </div>;
}
