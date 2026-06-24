import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  EMPTY_MAVLINK_PARAMS,
  filterMavlinkParamsByPeer,
  useSessionStore,
} from '../../../store/useSessionStore';
import {
  refreshMavlinkParams,
  type MavlinkParameterValue,
} from '../../../services/SessionBridge';

interface Props {
  sessionId: string;
}

function fmtTs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function fmtValue(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return value.toString();
  return Number(value.toPrecision(8)).toString();
}

function progressFor(params: MavlinkParameterValue[]): {
  received: number;
  expected: number;
  percent: number;
} {
  const received = params.length;
  const expected = params.reduce((max, param) => Math.max(max, param.paramCount), 0);
  const percent = expected > 0 ? Math.min(100, (received / expected) * 100) : 0;
  return { received, expected, percent };
}

function matchesQuery(param: MavlinkParameterValue, query: string): boolean {
  if (!query) return true;
  return [
    param.name,
    String(param.value),
    param.paramType,
    `${param.systemId}/${param.componentId}`,
    param.peerAddr ?? '',
  ].some((value) => value.toLowerCase().includes(query));
}

export default function MavlinkParameterPanel({ sessionId }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const rawParams = useSessionStore(
    (s) => s.mavlinkParamsBySession[sessionId] ?? EMPTY_MAVLINK_PARAMS,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const clearMavlinkParams = useSessionStore((s) => s.clearMavlinkParams);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const params = useMemo(() => {
    return Object.values(filterMavlinkParamsByPeer(rawParams, selectedPeerId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rawParams, selectedPeerId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return params.filter((param) => matchesQuery(param, q));
  }, [params, query]);

  const progress = progressFor(params);
  const isLive = status === 'connected';
  const isComplete = progress.expected > 0 && progress.received >= progress.expected;

  const handleRefresh = async () => {
    setWorkspaceError(null);
    setRefreshing(true);
    clearMavlinkParams(sessionId, selectedPeerId);
    try {
      await refreshMavlinkParams(sessionId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setWorkspaceError(`Parameter refresh failed: ${msg}`);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800 p-3">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="shrink-0 text-xs font-semibold tracking-wider text-slate-400">
          PARAMETERS
        </h3>
        <span className="font-mono text-[10px] tabular-nums text-slate-500">
          {progress.received.toLocaleString()}
          {progress.expected > 0 ? ` / ${progress.expected.toLocaleString()}` : ''}
        </span>
        {progress.expected > 0 && (
          <span className={isComplete ? 'text-[10px] text-emerald-400' : 'text-[10px] text-amber-400'}>
            {progress.percent.toFixed(0)}%
          </span>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={handleRefresh}
          disabled={!isLive || refreshing}
          title={!isLive ? 'Session not connected' : 'Request all parameters'}
          className="inline-flex h-6 items-center gap-1 rounded border border-emerald-700 bg-emerald-900/40 px-2 text-[10px] text-emerald-300 transition-colors hover:bg-emerald-800/40 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
          <span>{refreshing ? 'Requesting' : 'Refresh'}</span>
        </button>
      </div>

      <div className="mb-2 h-1 overflow-hidden rounded bg-slate-900">
        <div
          className={`h-full ${isComplete ? 'bg-emerald-500' : 'bg-amber-400'}`}
          style={{ width: `${progress.percent}%` }}
        />
      </div>

      <input
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search parameter..."
        className="mb-2 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
      />

      {!isLive && params.length === 0 && (
        <div className="py-4 text-center text-[10px] text-slate-500">
          Connect a live MAVLink session to read parameters.
        </div>
      )}

      {isLive && params.length === 0 && (
        <div className="py-4 text-center text-[10px] text-slate-500">
          Click Refresh to request the parameter list.
        </div>
      )}

      {params.length > 0 && filtered.length === 0 && (
        <div className="py-4 text-center text-[10px] text-slate-500">
          No matching parameters.
        </div>
      )}

      {filtered.length > 0 && (
        <div className="plot-scrollbar max-h-56 overflow-auto rounded border border-slate-700 bg-slate-900">
          <div className="sticky top-0 grid grid-cols-[minmax(8rem,1fr)_6rem_7rem_4.5rem_5rem] gap-2 border-b border-slate-700 bg-slate-900 px-2 py-1 text-[9px] uppercase text-slate-600">
            <span>Name</span>
            <span>Value</span>
            <span>Type</span>
            <span>Index</span>
            <span>Updated</span>
          </div>
          {filtered.map((param) => (
            <div
              key={`${param.peerId ?? 'local'}:${param.systemId}/${param.componentId}:${param.name}`}
              className="grid grid-cols-[minmax(8rem,1fr)_6rem_7rem_4.5rem_5rem] gap-2 border-b border-slate-800 px-2 py-1.5 text-[10px] last:border-b-0"
            >
              <span className="truncate font-mono text-slate-200" title={param.name}>
                {param.name}
              </span>
              <span className="truncate font-mono tabular-nums text-cyan-300" title={String(param.value)}>
                {fmtValue(param.value)}
              </span>
              <span className="truncate font-mono text-slate-500" title={param.paramType}>
                {param.paramType.replace('MAV_PARAM_TYPE_', '')}
              </span>
              <span className="font-mono tabular-nums text-slate-500">
                {param.paramIndex}
              </span>
              <span className="font-mono tabular-nums text-slate-500">
                {fmtTs(param.timestampMs)}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
