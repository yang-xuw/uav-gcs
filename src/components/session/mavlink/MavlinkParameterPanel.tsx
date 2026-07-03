import { useEffect, useMemo, useState } from 'react';
import { Check, Pencil, RefreshCw, X } from 'lucide-react';
import {
  EMPTY_MAVLINK_PARAMS,
  filterMavlinkParamsByPeer,
  useSessionStore,
} from '../../../store/useSessionStore';
import {
  refreshMavlinkParams,
  setMavlinkParam,
  type MavlinkParameterValue,
} from '../../../services/SessionBridge';
import {
  EMPTY_PX4_PARAMETER_METADATA_PACKS,
  countMetadataMatches,
  getPx4ParameterMetadataPack,
  inferPx4ParameterGroup,
  loadPx4ParameterMetadataPacks,
  selectPx4ParameterMetadataPack,
  type Px4ParameterMetadata,
  type Px4ParameterMetadataPack,
} from '../../../data/px4ParameterMetadata';

interface Props {
  sessionId: string;
}

interface PendingWrite {
  name: string;
  value: number;
  sentAtMs: number;
}

interface GroupedParams {
  group: string;
  params: MavlinkParameterValue[];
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

function paramKey(param: MavlinkParameterValue): string {
  return `${param.peerId ?? 'local'}:${param.systemId}/${param.componentId}:${param.name}`;
}

function isIntegerParam(paramType: string): boolean {
  return /(?:^|_)U?INT(?:8|16|32|64)$/.test(paramType);
}

function valuesClose(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
}

function optionLabelFor(
  metadata: Px4ParameterMetadata | undefined,
  value: number,
): string | null {
  const option = metadata?.values?.find((entry) => valuesClose(entry.value, value));
  return option?.label ?? null;
}

function fmtParamValue(param: MavlinkParameterValue, metadata?: Px4ParameterMetadata): string {
  const optionLabel = optionLabelFor(metadata, param.value);
  if (optionLabel) return `${optionLabel} (${fmtValue(param.value)})`;
  return fmtValue(param.value);
}

function rangeText(metadata?: Px4ParameterMetadata): string | null {
  if (!metadata) return null;
  if (metadata.min == null && metadata.max == null) return null;
  if (metadata.min != null && metadata.max != null) {
    return `${metadata.min}..${metadata.max}`;
  }
  if (metadata.min != null) return `>= ${metadata.min}`;
  return `<= ${metadata.max}`;
}

function metadataTitle(
  param: MavlinkParameterValue,
  group: string,
  metadata?: Px4ParameterMetadata,
): string {
  const parts = [param.name, `Group: ${group}`];
  if (metadata?.summary) parts.push(metadata.summary);
  if (metadata?.unit) parts.push(`Unit: ${metadata.unit}`);
  const range = rangeText(metadata);
  if (range) parts.push(`Range: ${range}`);
  if (metadata?.rebootRequired) parts.push('Reboot required');
  if (metadata?.values?.length) {
    parts.push(
      `Options: ${metadata.values
        .map((entry) => `${entry.value}=${entry.label}`)
        .join(', ')}`,
    );
  }
  return parts.join('\n');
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

function matchesQuery(
  param: MavlinkParameterValue,
  query: string,
  metadata?: Px4ParameterMetadata,
): boolean {
  if (!query) return true;
  const group = metadata?.group ?? inferPx4ParameterGroup(param.name);
  return [
    param.name,
    String(param.value),
    param.paramType,
    `${param.systemId}/${param.componentId}`,
    param.peerAddr ?? '',
    group,
    metadata?.summary ?? '',
    metadata?.unit ?? '',
    ...(metadata?.values?.map((entry) => `${entry.value} ${entry.label}`) ?? []),
  ].some((value) => value.toLowerCase().includes(query));
}

function groupParams(
  params: MavlinkParameterValue[],
  metadataByName: Record<string, Px4ParameterMetadata>,
): GroupedParams[] {
  const grouped = new Map<string, MavlinkParameterValue[]>();
  for (const param of params) {
    const group = metadataByName[param.name]?.group ?? inferPx4ParameterGroup(param.name);
    const existing = grouped.get(group);
    if (existing) {
      existing.push(param);
    } else {
      grouped.set(group, [param]);
    }
  }

  return Array.from(grouped.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, groupParams]) => ({
      group,
      params: groupParams.sort((a, b) => a.name.localeCompare(b.name)),
    }));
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
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftValue, setDraftValue] = useState('');
  const [settingKey, setSettingKey] = useState<string | null>(null);
  const [pendingWrites, setPendingWrites] = useState<Record<string, PendingWrite>>({});
  const [metadataPackId, setMetadataPackId] = useState('auto');
  const [metadataPacks, setMetadataPacks] = useState<Px4ParameterMetadataPack[]>(
    EMPTY_PX4_PARAMETER_METADATA_PACKS,
  );

  const params = useMemo(() => {
    return Object.values(filterMavlinkParamsByPeer(rawParams, selectedPeerId))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rawParams, selectedPeerId]);

  const metadataSelection = useMemo((): {
    pack: Px4ParameterMetadataPack;
    matched: number;
    autoPack: Px4ParameterMetadataPack;
  } => {
    const names = params.map((param) => param.name);
    const autoSelection = selectPx4ParameterMetadataPack(names, metadataPacks);
    if (metadataPackId === 'auto') {
      return {
        pack: autoSelection.pack,
        matched: autoSelection.matched,
        autoPack: autoSelection.pack,
      };
    }

    const selectedPack =
      getPx4ParameterMetadataPack(metadataPackId, metadataPacks) ?? autoSelection.pack;
    return {
      pack: selectedPack,
      matched: countMetadataMatches(selectedPack, names),
      autoPack: autoSelection.pack,
    };
  }, [metadataPackId, metadataPacks, params]);

  const metadataByName = metadataSelection.pack.params;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return params.filter((param) => matchesQuery(param, q, metadataByName[param.name]));
  }, [metadataByName, params, query]);

  const groupedFiltered = useMemo(() => {
    return groupParams(filtered, metadataByName);
  }, [filtered, metadataByName]);

  const progress = progressFor(params);
  const isLive = status === 'connected';
  const isComplete = progress.expected > 0 && progress.received >= progress.expected;
  const metadataCoverage =
    params.length > 0 ? Math.round((metadataSelection.matched / params.length) * 100) : 0;

  useEffect(() => {
    setEditingKey(null);
    setDraftValue('');
    setSettingKey(null);
    setPendingWrites({});
  }, [sessionId, selectedPeerId]);

  useEffect(() => {
    let disposed = false;
    void loadPx4ParameterMetadataPacks()
      .then((packs) => {
        if (!disposed) setMetadataPacks(packs);
      })
      .catch((error) => {
        if (!disposed) {
          const msg = error instanceof Error ? error.message : String(error);
          setWorkspaceError(`PX4 metadata load failed: ${msg}`);
        }
      });
    return () => {
      disposed = true;
    };
  }, [setWorkspaceError]);

  useEffect(() => {
    const entries = Object.entries(pendingWrites);
    if (entries.length === 0) return;

    const byKey = new Map(params.map((param) => [paramKey(param), param]));
    const nextWrites = { ...pendingWrites };
    const rejected: string[] = [];
    let changed = false;

    for (const [key, pending] of entries) {
      const param = byKey.get(key);
      if (!param || param.timestampMs < pending.sentAtMs) continue;

      delete nextWrites[key];
      changed = true;
      if (!valuesClose(param.value, pending.value)) {
        rejected.push(`${pending.name}: ${fmtValue(param.value)}`);
      }
    }

    if (changed) {
      setPendingWrites(nextWrites);
    }
    if (rejected.length > 0) {
      setWorkspaceError(`Parameter write was not accepted: ${rejected.join(', ')}`);
    }
  }, [params, pendingWrites, setWorkspaceError]);

  const handleRefresh = async () => {
    setWorkspaceError(null);
    cancelEdit();
    setPendingWrites({});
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

  const startEdit = (param: MavlinkParameterValue) => {
    setWorkspaceError(null);
    setEditingKey(paramKey(param));
    setDraftValue(fmtValue(param.value));
  };

  const cancelEdit = () => {
    setEditingKey(null);
    setDraftValue('');
  };

  const commitEdit = async (param: MavlinkParameterValue) => {
    const key = paramKey(param);
    const raw = draftValue.trim();
    const nextValue = Number(raw);

    if (!raw || !Number.isFinite(nextValue)) {
      setWorkspaceError(`Invalid value for ${param.name}`);
      return;
    }
    if (isIntegerParam(param.paramType) && !Number.isInteger(nextValue)) {
      setWorkspaceError(`${param.name} requires an integer value`);
      return;
    }
    if (valuesClose(nextValue, param.value)) {
      cancelEdit();
      return;
    }
    if (
      !window.confirm(
        `Set ${param.name} from ${fmtValue(param.value)} to ${fmtValue(nextValue)}?`,
      )
    ) {
      return;
    }

    setWorkspaceError(null);
    setSettingKey(key);
    try {
      await setMavlinkParam(sessionId, {
        name: param.name,
        value: nextValue,
        paramType: param.paramType,
        systemId: param.systemId,
        componentId: param.componentId,
      });

      const sentAtMs = Date.now();
      setPendingWrites((current) => ({
        ...current,
        [key]: { name: param.name, value: nextValue, sentAtMs },
      }));
      window.setTimeout(() => {
        let timedOut = false;
        setPendingWrites((current) => {
          const pending = current[key];
          if (!pending || pending.sentAtMs !== sentAtMs) return current;
          const next = { ...current };
          delete next[key];
          timedOut = true;
          return next;
        });
        if (timedOut) {
          setWorkspaceError(`Parameter write timed out: ${param.name}`);
        }
      }, 5000);
      cancelEdit();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setWorkspaceError(`Parameter write failed: ${msg}`);
    } finally {
      setSettingKey((current) => (current === key ? null : current));
    }
  };

  return (
    <div className="flex h-full flex-col rounded-lg border border-slate-700 bg-slate-800 p-3">
      <div className="mb-3 flex shrink-0 items-center gap-2">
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
        <select
          value={metadataPackId}
          onChange={(event) => setMetadataPackId(event.target.value)}
          title="PX4 parameter metadata"
          className="h-6 rounded border border-slate-700 bg-slate-900 px-1 text-[10px] text-slate-300 outline-none focus:border-emerald-600"
        >
          <option value="auto">Auto: {metadataSelection.autoPack.label}</option>
          {metadataPacks.map((pack) => (
            <option key={pack.id} value={pack.id}>
              {pack.label}
            </option>
          ))}
        </select>
        <span
          className="font-mono text-[10px] tabular-nums text-slate-500"
          title={`${metadataSelection.matched} parameters matched in ${metadataSelection.pack.label}`}
        >
          Meta {metadataCoverage}%
        </span>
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

      <div className="mb-2 h-1 shrink-0 overflow-hidden rounded bg-slate-900">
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
        className="mb-2 w-full shrink-0 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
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
        <div className="plot-scrollbar min-h-0 flex-1 overflow-auto rounded border border-slate-700 bg-slate-900">
          <div className="sticky top-0 grid grid-cols-[minmax(11rem,1.3fr)_8.5rem_4rem_7rem_4.5rem_5rem_4.5rem] gap-2 border-b border-slate-700 bg-slate-900 px-2 py-1 text-[9px] uppercase text-slate-600">
            <span>Name</span>
            <span>Value</span>
            <span>Unit</span>
            <span>Type</span>
            <span>Index</span>
            <span>Updated</span>
            <span className="text-right">Edit</span>
          </div>
          {groupedFiltered.map((group) => (
            <div key={group.group}>
              <div className="border-b border-slate-800 bg-slate-950/70 px-2 py-1 text-[9px] uppercase tracking-wide text-slate-500">
                {group.group}
                <span className="ml-2 font-mono text-slate-600">
                  {group.params.length}
                </span>
              </div>
              {group.params.map((param) => {
                const key = paramKey(param);
                const metadata = metadataByName[param.name];
                const isEditing = editingKey === key;
                const isSetting = settingKey === key;
                const isPending = Boolean(pendingWrites[key]);
                const editDisabled = !isLive || refreshing || isSetting || isPending;
                const enumValues = metadata?.values;
                const hasCurrentEnumValue =
                  enumValues?.some((entry) => valuesClose(entry.value, Number(draftValue))) ?? true;
                return (
                  <div
                    key={key}
                    className="grid grid-cols-[minmax(11rem,1.3fr)_8.5rem_4rem_7rem_4.5rem_5rem_4.5rem] gap-2 border-b border-slate-800 px-2 py-1.5 text-[10px] last:border-b-0"
                  >
                    <span
                      className="min-w-0"
                      title={metadataTitle(param, group.group, metadata)}
                    >
                      <span className="block truncate font-mono text-slate-200">
                        {param.name}
                      </span>
                      {metadata?.summary && (
                        <span className="block truncate text-[9px] text-slate-500">
                          {metadata.summary}
                        </span>
                      )}
                    </span>
                    {isEditing ? (
                      enumValues?.length ? (
                        <span className="flex min-w-0 items-center gap-1">
                          <select
                            value={hasCurrentEnumValue ? draftValue : ''}
                            onChange={(event) => {
                              if (event.target.value) setDraftValue(event.target.value);
                            }}
                            className="h-5 min-w-0 flex-1 rounded border border-emerald-700 bg-slate-950 px-1 font-mono tabular-nums text-cyan-200 outline-none focus:border-emerald-400"
                            autoFocus
                          >
                            {!hasCurrentEnumValue && <option value="">Raw</option>}
                            {enumValues.map((entry) => (
                              <option key={entry.value} value={entry.value}>
                                {entry.label} ({entry.value})
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            step={isIntegerParam(param.paramType) ? 1 : 'any'}
                            value={draftValue}
                            onChange={(event) => setDraftValue(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                void commitEdit(param);
                              } else if (event.key === 'Escape') {
                                cancelEdit();
                              }
                            }}
                            className="h-5 w-14 rounded border border-slate-700 bg-slate-950 px-1 font-mono tabular-nums text-cyan-200 outline-none focus:border-emerald-400"
                            title="Raw value"
                          />
                        </span>
                      ) : (
                        <input
                          type="number"
                          step={isIntegerParam(param.paramType) ? 1 : 'any'}
                          value={draftValue}
                          onChange={(event) => setDraftValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              void commitEdit(param);
                            } else if (event.key === 'Escape') {
                              cancelEdit();
                            }
                          }}
                          className="h-5 min-w-0 rounded border border-emerald-700 bg-slate-950 px-1 font-mono tabular-nums text-cyan-200 outline-none focus:border-emerald-400"
                          autoFocus
                        />
                      )
                    ) : (
                      <span
                        className={`truncate font-mono tabular-nums ${
                          isPending ? 'text-amber-300' : 'text-cyan-300'
                        }`}
                        title={
                          isPending
                            ? `Waiting for ${fmtValue(pendingWrites[key].value)}`
                            : String(param.value)
                        }
                      >
                        {fmtParamValue(param, metadata)}
                      </span>
                    )}
                    <span className="truncate font-mono text-slate-500" title={metadata?.unit}>
                      {metadata?.unit ?? ''}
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
                    <span className="flex items-center justify-end gap-1">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            title="Apply"
                            onClick={() => void commitEdit(param)}
                            disabled={isSetting}
                            className="inline-flex h-5 w-5 items-center justify-center rounded border border-emerald-700 bg-emerald-900/40 text-emerald-300 transition-colors hover:bg-emerald-800/50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Check size={12} />
                          </button>
                          <button
                            type="button"
                            title="Cancel"
                            onClick={cancelEdit}
                            disabled={isSetting}
                            className="inline-flex h-5 w-5 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-400 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <X size={12} />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          title={
                            !isLive
                              ? 'Session not connected'
                              : refreshing
                                ? 'Parameter refresh in progress'
                              : isPending
                                ? 'Waiting for parameter response'
                                : 'Edit parameter'
                          }
                          onClick={() => startEdit(param)}
                          disabled={editDisabled}
                          className="inline-flex h-5 w-5 items-center justify-center rounded border border-slate-700 bg-slate-800 text-slate-300 transition-colors hover:border-emerald-700 hover:bg-emerald-900/30 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
