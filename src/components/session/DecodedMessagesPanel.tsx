import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_DECODED_GROUPS,
  filterDecodedGroupsByPeer,
  RATE_WINDOW_MS,
  RATE_DECAY_REFRESH_MS,
  useSessionStore,
  type DecodedMessageGroup,
} from '../../store/useSessionStore';
import DecodedMessageDetail from './DecodedMessageDetail';
import MavlinkDecodedPanel from './mavlink/MavlinkDecodedPanel';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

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

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function DecodedMessagesPanel({ sessionId }: Props) {
  const parserId = useSessionStore((s) => s.sessionsById[sessionId]?.parser.id ?? null);

  if (parserId === 'mavlink') {
    return <MavlinkDecodedPanel sessionId={sessionId} />;
  }

  return <GenericDecodedMessagesPanel sessionId={sessionId} />;
}

function GenericDecodedMessagesPanel({ sessionId }: Props) {
  const unfilteredGroups = useSessionStore(
    (s) => s.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const caps = useSessionStore((s) => {
    const parserId = s.sessionsById[sessionId]?.parser.id;
    if (!parserId) return null;
    return s.parserDescriptors.find((descriptor) => descriptor.id === parserId)?.capabilities ?? null;
  });
  const clearDecodedGroups = useSessionStore((s) => s.clearDecodedGroups);

  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [snapshot, setSnapshot] = useState<Record<string, DecodedMessageGroup> | null>(null);
  const [captureTimeMs, setCaptureTimeMs] = useState<number>(0);

  // Local refresh tick for rate decay.
  const [tick, setTick] = useState(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rawGroups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );

  // Reset on session change.
  useEffect(() => {
    setQuery('');
    setSelectedKey(null);
    setPaused(false);
    setSnapshot(null);
    setCaptureTimeMs(0);
  }, [sessionId]);

  // Rate decay timer.
  useEffect(() => {
    if (paused) {
      if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; }
      return;
    }
    tickRef.current = setInterval(() => setTick((t) => t + 1), RATE_DECAY_REFRESH_MS);
    return () => {
      if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; }
    };
  }, [paused]);

  // Pause: capture groups. Resume: discard.
  useEffect(() => {
    if (paused && snapshot === null) {
      setSnapshot(rawGroups);
      setCaptureTimeMs(Date.now());
    }
    if (!paused && snapshot !== null) {
      setSnapshot(null);
      setCaptureTimeMs(0);
    }
  }, [paused]);

  // Current data source.  `tick` drives re-renders for rate decay.
  const liveNow = Date.now();
  void tick;

  const groups = snapshot ?? rawGroups;
  const effectiveNow = snapshot ? captureTimeMs : liveNow;

  // Sorted group list.
  const sorted = useMemo(() => {
    return Object.values(groups).sort((a, b) => {
      const nameCmp = a.messageName.localeCompare(b.messageName, undefined, { sensitivity: 'base' });
      if (nameCmp !== 0) return nameCmp;
      return a.messageKey.localeCompare(b.messageKey);
    });
  }, [groups]);

  // Search filter.
  const filtered = useMemo(() => {
    if (!query.trim()) return sorted;
    const q = query.toLowerCase();
    return sorted.filter((g) => {
      if (g.messageName.toLowerCase().includes(q)) return true;
      if (g.messageKey.toLowerCase().includes(q)) return true;
      const meta = g.lastMessage.meta;
      if (meta) {
        for (const [k, v] of Object.entries(meta)) {
          if (k.toLowerCase().includes(q)) return true;
          if (v !== null && String(v).toLowerCase().includes(q)) return true;
        }
      }
      return false;
    });
  }, [sorted, query]);

  // Effective selected group.
  const effectiveSelected = useMemo(() => {
    if (selectedKey && filtered.some((g) => g.messageKey === selectedKey)) {
      return groups[selectedKey] ?? null;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedKey, groups]);

  // Total message count.
  const totalCount = useMemo(() => {
    return Object.values(groups).reduce((sum, g) => sum + g.count, 0);
  }, [groups]);

  // --- Handlers ---

  const handlePause = () => setPaused((v) => !v);

  const handleClear = () => {
    clearDecodedGroups(sessionId, selectedPeerId);
    setSelectedKey(null);
    if (paused) {
      setSnapshot({});
    }
  };

  // --- Render ---

  const isLive = status === 'connected' || status === 'ready';
  const unsupported = caps === null || !caps.decodedView;

  const renderContent = () => {
    if (unsupported) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          This parser does not expose decoded messages.
        </div>
      );
    }

    if (!isLive && sorted.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          Connect to observe decoded messages.
        </div>
      );
    }

    if (isLive && sorted.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          No decoded messages observed yet.
        </div>
      );
    }

    if (query.trim() && filtered.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          No matching decoded groups.
        </div>
      );
    }

    return (
      <div className="flex h-full">
        {/* Left: group list */}
        <div className="w-72 shrink-0 border-r border-slate-800 flex flex-col">
          <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
            {filtered.map((g) => {
              const isSelected = g.messageKey === (effectiveSelected?.messageKey ?? '');
              const rate = computeRate(g.recentTimestamps, effectiveNow);
              return (
                <div
                  key={g.messageKey}
                  onClick={() => setSelectedKey(g.messageKey)}
                  className={`px-2 py-1.5 cursor-pointer border-b border-slate-800/50 transition-colors ${
                    isSelected
                      ? 'bg-slate-800 border-l-2 border-l-emerald-400'
                      : 'hover:bg-slate-900 border-l-2 border-l-transparent'
                  }`}
                >
                  <div className="text-[11px] text-slate-200 truncate font-mono">
                    {g.messageName}
                  </div>
                  <div className="text-[10px] text-slate-600 truncate">{g.messageKey}</div>
                  <div className="flex gap-3 mt-0.5 text-[10px] tabular-nums">
                    <span className="text-slate-500">{g.count.toLocaleString()}</span>
                    <span className="text-cyan-500">{rate.toFixed(1)} Hz</span>
                    <span className="text-slate-600">{fmtTs(g.lastSeenMs)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: detail */}
        <div className="flex-1 overflow-hidden">
          <DecodedMessageDetail
            group={effectiveSelected}
            displayedRateHz={
              effectiveSelected ? computeRate(effectiveSelected.recentTimestamps, effectiveNow) : 0
            }
          />
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 text-xs">
        <span className="text-slate-500 tabular-nums">
          {sorted.length} groups / {totalCount.toLocaleString()} msgs
        </span>

        {/* Search */}
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search..."
          className="w-40 bg-slate-800 border border-slate-700 rounded px-2 py-0.5 text-[11px] text-slate-200 focus:outline-none focus:border-emerald-500"
        />

        <div className="flex-1" />

        <button
          onClick={handlePause}
          className={`px-2 py-0.5 text-[10px] rounded ${
            paused ? 'bg-amber-900/40 text-amber-300' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          {paused ? 'Paused' : 'Pause'}
        </button>

        <button
          onClick={handleClear}
          className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
        >
          Clear
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden">{renderContent()}</div>
    </div>
  );
}
