import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Trash2 } from 'lucide-react';
import {
  EMPTY_DECODED_GROUPS,
  EMPTY_MAVLINK_PROTOCOL_STATS,
  filterDecodedGroupsByPeer,
  RATE_DECAY_REFRESH_MS,
  RATE_WINDOW_MS,
  useSessionStore,
  type DecodedMessageGroup,
  type MavlinkHeartbeatSummary,
  type MavlinkProtocolStats,
  type MavlinkSourceStats,
} from '../../../store/useSessionStore';
import DecodedMessageDetail from '../DecodedMessageDetail';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

type DecodedField = DecodedMessageGroup['lastMessage']['fields'][number];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtTs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const mmm = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

function computeRate(timestamps: number[], now: number): number {
  const cutoff = now - RATE_WINDOW_MS;
  const inWindow = timestamps.filter((t) => t > cutoff).length;
  return inWindow / (RATE_WINDOW_MS / 1000);
}

function metaNumber(group: DecodedMessageGroup, key: string): number | null {
  const value = group.lastMessage.meta?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function messageId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'messageId');
}

function systemId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'systemId');
}

function componentId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'componentId');
}

function packetSequence(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'packetSequence') ?? metaNumber(group, 'sequence');
}

function sourceLabel(group: DecodedMessageGroup): string {
  const sys = systemId(group);
  const comp = componentId(group);
  if (sys == null || comp == null) return '-';
  return `${sys}/${comp}`;
}

function messageIdLabel(group: DecodedMessageGroup): string {
  const id = messageId(group);
  return id == null ? '-' : String(id);
}

function fieldValueToText(field: DecodedField): string {
  switch (field.kind) {
    case 'number':
      return field.unit ? `${field.value} ${field.unit}` : String(field.value);
    case 'string':
      return field.value;
    case 'boolean':
      return field.value ? 'true' : 'false';
    case 'array':
      return JSON.stringify(field.value);
    default:
      return '';
  }
}

function matchesQuery(group: DecodedMessageGroup, q: string): boolean {
  const haystack = [
    group.messageName,
    group.messageKey,
    messageIdLabel(group),
    sourceLabel(group),
    group.lastMessage.peerAddr ?? '',
  ];

  for (const [key, value] of Object.entries(group.lastMessage.meta ?? {})) {
    haystack.push(key, value == null ? 'null' : String(value));
  }

  for (const field of group.lastMessage.fields) {
    haystack.push(field.key, field.kind, fieldValueToText(field));
  }

  return haystack.some((value) => value.toLowerCase().includes(q));
}

function compareNumberOrLast(a: number | null, b: number | null): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a - b;
}

function sourceStatsLabel(source: MavlinkSourceStats): string {
  return `${source.systemId}/${source.componentId}`;
}

function groupHeartbeatSummary(group: DecodedMessageGroup): MavlinkHeartbeatSummary | undefined {
  if (group.messageName.toUpperCase() !== 'HEARTBEAT') return undefined;
  const fieldValue = (key: string): string | number | boolean | null => {
    const field = group.lastMessage.fields.find((item) => item.key === key);
    if (!field) return null;
    switch (field.kind) {
      case 'number':
        return field.value;
      case 'string':
        return field.value;
      case 'boolean':
        return field.value;
      case 'array':
        return JSON.stringify(field.value);
      default:
        return null;
    }
  };
  const fieldString = (key: string): string | null => {
    const value = fieldValue(key);
    return value == null ? null : String(value);
  };
  const baseMode = fieldValue('base_mode');
  const armed = typeof baseMode === 'number'
    ? (Math.trunc(baseMode) & 128) !== 0
    : typeof baseMode === 'string' && baseMode.includes('MAV_MODE_FLAG_SAFETY_ARMED');

  return {
    armed,
    vehicleType: fieldString('mavtype') ?? fieldString('type'),
    autopilot: fieldString('autopilot'),
    baseMode: fieldString('base_mode'),
    customMode: fieldString('custom_mode'),
    systemStatus: fieldString('system_status'),
    lastSeenMs: group.lastSeenMs,
  };
}

function buildFallbackSourcesFromGroups(
  groups: Record<string, DecodedMessageGroup>,
): MavlinkSourceStats[] {
  const sources: Record<string, MavlinkSourceStats> = {};

  for (const group of Object.values(groups)) {
    const sys = systemId(group);
    const comp = componentId(group);
    const msgId = messageId(group);
    if (sys == null || comp == null || msgId == null) continue;

    const sourceKey = `${group.lastMessage.peerId ?? 'local'}:${sys}/${comp}`;
    const existing = sources[sourceKey];
    const messageTypeKey = `${msgId}:${group.messageName}`;
    const messageTypeKeys =
      existing && existing.messageTypeKeys.includes(messageTypeKey)
        ? existing.messageTypeKeys
        : [...(existing?.messageTypeKeys ?? []), messageTypeKey].sort();
    const isNewer = !existing || group.lastSeenMs >= existing.lastSeenMs;
    const heartbeat = groupHeartbeatSummary(group) ?? existing?.heartbeat;

    sources[sourceKey] = {
      sourceKey,
      peerId: group.lastMessage.peerId,
      peerAddr: group.lastMessage.peerAddr,
      systemId: sys,
      componentId: comp,
      packetCount: (existing?.packetCount ?? 0) + group.count,
      messageTypeKeys,
      lastMessageName: isNewer ? group.messageName : existing.lastMessageName,
      lastMessageId: isNewer ? msgId : existing.lastMessageId,
      lastSequence: isNewer ? packetSequence(group) : existing.lastSequence,
      missingPackets: 0,
      sequenceGaps: 0,
      sequenceResets: 0,
      lastSeenMs: isNewer ? group.lastSeenMs : existing.lastSeenMs,
      recentTimestamps: [
        ...(existing?.recentTimestamps ?? []),
        ...group.recentTimestamps,
      ].slice(-5000),
      heartbeat,
    };
  }

  return Object.values(sources);
}

function filterStatsSources(
  stats: MavlinkProtocolStats,
  selectedPeerId: string | null,
): MavlinkSourceStats[] {
  return Object.values(stats.sources).filter((source) =>
    !selectedPeerId || source.peerId === selectedPeerId,
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function MavlinkDecodedPanel({ sessionId }: Props) {
  const unfilteredGroups = useSessionStore(
    (s) => s.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS,
  );
  const rawProtocolStats = useSessionStore(
    (s) => s.mavlinkProtocolStatsBySession[sessionId] ?? EMPTY_MAVLINK_PROTOCOL_STATS,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const clearDecodedGroups = useSessionStore((s) => s.clearDecodedGroups);

  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [snapshot, setSnapshot] = useState<Record<string, DecodedMessageGroup> | null>(null);
  const [statsSnapshot, setStatsSnapshot] = useState<MavlinkProtocolStats | null>(null);
  const [captureTimeMs, setCaptureTimeMs] = useState(0);
  const [tick, setTick] = useState(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const rawGroups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );

  useEffect(() => {
    setQuery('');
    setSelectedKey(null);
    setPaused(false);
    setSnapshot(null);
    setStatsSnapshot(null);
    setCaptureTimeMs(0);
  }, [sessionId]);

  useEffect(() => {
    if (paused) {
      if (tickRef.current) {
        clearInterval(tickRef.current);
        tickRef.current = null;
      }
      return;
    }

    tickRef.current = setInterval(() => setTick((t) => t + 1), RATE_DECAY_REFRESH_MS);
    return () => {
      if (tickRef.current) {
        clearInterval(tickRef.current);
        tickRef.current = null;
      }
    };
  }, [paused]);

  useEffect(() => {
    if (paused) {
      setSnapshot((current) => current ?? rawGroups);
      setStatsSnapshot((current) => current ?? rawProtocolStats);
      setCaptureTimeMs((current) => (current === 0 ? Date.now() : current));
      return;
    }

    setSnapshot(null);
    setStatsSnapshot(null);
    setCaptureTimeMs(0);
  }, [paused, rawGroups, rawProtocolStats]);

  const liveNow = Date.now();
  void tick;

  const groups = snapshot ?? rawGroups;
  const protocolStats = statsSnapshot ?? rawProtocolStats;
  const effectiveNow = snapshot ? captureTimeMs : liveNow;

  const sorted = useMemo(() => {
    return Object.values(groups).sort((a, b) => {
      const sysCmp = compareNumberOrLast(systemId(a), systemId(b));
      if (sysCmp !== 0) return sysCmp;
      const compCmp = compareNumberOrLast(componentId(a), componentId(b));
      if (compCmp !== 0) return compCmp;
      const idCmp = compareNumberOrLast(messageId(a), messageId(b));
      if (idCmp !== 0) return idCmp;
      const nameCmp = a.messageName.localeCompare(b.messageName, undefined, { sensitivity: 'base' });
      if (nameCmp !== 0) return nameCmp;
      return a.messageKey.localeCompare(b.messageKey);
    });
  }, [groups]);

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return sorted;
    return sorted.filter((group) => matchesQuery(group, trimmed));
  }, [sorted, query]);

  const effectiveSelected = useMemo(() => {
    if (selectedKey && filtered.some((group) => group.messageKey === selectedKey)) {
      return groups[selectedKey] ?? null;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedKey, groups]);

  const totalCount = useMemo(() => {
    return Object.values(groups).reduce((sum, group) => sum + group.count, 0);
  }, [groups]);

  const sourceCount = useMemo(() => {
    const sources = new Set<string>();
    for (const group of Object.values(groups)) {
      const source = sourceLabel(group);
      if (source !== '-') sources.add(source);
    }
    return sources.size;
  }, [groups]);

  const sourceRows = useMemo(() => {
    const statsSources = filterStatsSources(protocolStats, selectedPeerId);
    if (statsSources.length > 0) return statsSources;
    return buildFallbackSourcesFromGroups(groups);
  }, [protocolStats, selectedPeerId, groups]);

  const handlePause = () => setPaused((value) => !value);

  const handleClear = () => {
    clearDecodedGroups(sessionId, selectedPeerId);
    setSelectedKey(null);
    if (paused) {
      setSnapshot({});
      setStatsSnapshot(EMPTY_MAVLINK_PROTOCOL_STATS);
    }
  };

  const isLive = status === 'connected' || status === 'ready';

  const renderContent = () => {
    if (!isLive && sorted.length === 0) {
      return (
        <div className="flex h-full items-center justify-center text-xs text-slate-600">
          Connect to inspect MAVLink messages.
        </div>
      );
    }

    if (isLive && sorted.length === 0) {
      return (
        <div className="flex h-full items-center justify-center text-xs text-slate-600">
          No MAVLink messages observed yet.
        </div>
      );
    }

    if (query.trim() && filtered.length === 0) {
      return (
        <div className="flex h-full items-center justify-center text-xs text-slate-600">
          No matching MAVLink messages.
        </div>
      );
    }

    const selectedRate = effectiveSelected
      ? computeRate(effectiveSelected.recentTimestamps, effectiveNow)
      : 0;

    return (
      <div className="flex h-full min-w-0">
        <div className="flex w-[30rem] shrink-0 flex-col border-r border-slate-800">
          <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_4.5rem_4rem_5.5rem] gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-1.5 text-[10px] uppercase text-slate-500">
            <span>Message</span>
            <span>ID</span>
            <span>Source</span>
            <span>Hz</span>
            <span>Last</span>
          </div>
          <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
            {filtered.map((group) => {
              const isSelected = group.messageKey === (effectiveSelected?.messageKey ?? '');
              const rate = computeRate(group.recentTimestamps, effectiveNow);
              return (
                <button
                  key={group.messageKey}
                  type="button"
                  onClick={() => setSelectedKey(group.messageKey)}
                  className={`grid w-full grid-cols-[minmax(0,1fr)_3.5rem_4.5rem_4rem_5.5rem] gap-2 border-b border-slate-800/60 border-l-2 px-3 py-2 text-left tabular-nums transition-colors ${
                    isSelected
                      ? 'border-l-emerald-400 bg-slate-800'
                      : 'border-l-transparent hover:bg-slate-900'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-mono text-[11px] text-slate-200">
                      {group.messageName}
                    </span>
                    <span className="block truncate text-[10px] text-slate-600">
                      {group.count.toLocaleString()} packets
                    </span>
                  </span>
                  <span className="self-center font-mono text-[11px] text-slate-400">
                    {messageIdLabel(group)}
                  </span>
                  <span className="self-center font-mono text-[11px] text-cyan-400">
                    {sourceLabel(group)}
                  </span>
                  <span className="self-center font-mono text-[11px] text-slate-400">
                    {rate.toFixed(1)}
                  </span>
                  <span className="self-center font-mono text-[10px] text-slate-500">
                    {fmtTs(group.lastSeenMs)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-hidden">
            <DecodedMessageDetail group={effectiveSelected} displayedRateHz={selectedRate} />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <div className="flex items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-xs">
        <span className="font-semibold text-slate-300">MAVLink Inspector</span>
        <span className="text-slate-500 tabular-nums">
          {sorted.length} messages / {totalCount.toLocaleString()} packets
        </span>
        <span className="text-slate-500 tabular-nums">{sourceCount} sources</span>

        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search message, field, source..."
          className="w-64 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
        />

        <div className="flex-1" />

        <button
          type="button"
          onClick={handlePause}
          aria-label={paused ? 'Resume MAVLink inspector' : 'Pause MAVLink inspector'}
          aria-pressed={paused}
          title={paused ? 'Resume MAVLink inspector' : 'Pause MAVLink inspector'}
          className={`rounded px-1 py-0.5 transition-colors ${
            paused ? 'bg-amber-900/40 text-amber-300' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          {paused ? <Play size={12} /> : <Pause size={12} />}
        </button>

        <button
          type="button"
          onClick={handleClear}
          title="Clear decoded message history"
          className="flex h-6 items-center gap-1 rounded px-2 text-[10px] text-slate-500 transition-colors hover:text-red-400 focus-visible:outline focus-visible:outline-1 focus-visible:outline-red-400"
        >
          <Trash2 size={12} />
          <span>Clear</span>
        </button>
      </div>

      {sourceRows.length > 0 && (
        <ProtocolStatsPanel sources={sourceRows} />
      )}

      <div className="min-h-0 flex-1 overflow-hidden">{renderContent()}</div>
    </div>
  );
}

function ProtocolStatsPanel({
  sources,
}: {
  sources: MavlinkSourceStats[];
}) {
  const totalPackets = sources.reduce((sum, source) => sum + source.packetCount, 0);
  const totalMissing = sources.reduce((sum, source) => sum + source.missingPackets, 0);
  const totalGaps = sources.reduce((sum, source) => sum + source.sequenceGaps, 0);
  const totalResets = sources.reduce((sum, source) => sum + source.sequenceResets, 0);
  const expectedPackets = totalPackets + totalMissing;
  const totalLoss = expectedPackets > 0 ? (totalMissing / expectedPackets) * 100 : 0;
  const sourceLabels = sources
    .map(sourceStatsLabel)
    .sort((a, b) => a.localeCompare(b))
    .join(', ');

  return (
    <div className="shrink-0 border-b border-slate-800 bg-slate-950">
      <div className="plot-scrollbar-horizontal flex items-center gap-4 overflow-x-auto whitespace-nowrap px-3 py-1.5 text-[10px]">
        <ProtocolMetric
          label="Sources"
          value={String(sources.length)}
          title={sourceLabels ? `Sources: ${sourceLabels}` : undefined}
        />
        <ProtocolMetric label="Packets" value={totalPackets.toLocaleString()} />
        <ProtocolMetric label="Missing" value={totalMissing.toLocaleString()} tone={totalMissing > 0 ? 'warn' : 'normal'} />
        <ProtocolMetric label="Loss" value={`${totalLoss.toFixed(2)}%`} tone={totalMissing > 0 ? 'warn' : 'normal'} />
        <ProtocolMetric label="Seq Gaps" value={totalGaps.toLocaleString()} tone={totalGaps > 0 ? 'warn' : 'normal'} />
        <ProtocolMetric label="Resets" value={totalResets.toLocaleString()} tone={totalResets > 0 ? 'warn' : 'normal'} />
      </div>
    </div>
  );
}

function ProtocolMetric({
  label,
  value,
  tone = 'normal',
  title,
}: {
  label: string;
  value: string;
  tone?: 'normal' | 'warn';
  title?: string;
}) {
  return (
    <div className="inline-flex items-baseline gap-1.5" title={title}>
      <span className="text-slate-600">{label}</span>
      <span className={`font-mono tabular-nums ${tone === 'warn' ? 'text-amber-300' : 'text-slate-300'}`}>
        {value}
      </span>
    </div>
  );
}
