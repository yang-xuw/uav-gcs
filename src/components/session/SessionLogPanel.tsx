import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_LOGS,
  filterLogsByPeer,
  useSessionStore,
} from '../../store/useSessionStore';
import type { SessionLogEntry } from '../../services/SessionBridge';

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

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function SessionLogPanel({ sessionId }: Props) {
  const allLogs = useSessionStore((s) => s.logsBySession[sessionId] ?? EMPTY_LOGS);
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const clearLogs = useSessionStore((s) => s.clearLogs);

  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [snapshot, setSnapshot] = useState<SessionLogEntry[] | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const logs = useMemo(
    () => filterLogsByPeer(allLogs, selectedPeerId),
    [allLogs, selectedPeerId],
  );

  // Reset on session change.
  useEffect(() => {
    setPaused(false);
    setAutoScroll(true);
    setSnapshot(null);
  }, [sessionId]);

  // Pause: capture snapshot. Resume: discard.
  useEffect(() => {
    if (paused && snapshot === null) {
      setSnapshot(logs);
    }
    if (!paused && snapshot !== null) {
      setSnapshot(null);
    }
  }, [paused, logs.length]);

  // Auto-scroll.
  useEffect(() => {
    if (!autoScroll || paused) return;
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  });

  const rendered = snapshot ?? logs;
  const isLive = status === 'connected' || status === 'ready';

  const handlePause = () => setPaused((v) => !v);

  const handleClear = () => {
    clearLogs(sessionId, selectedPeerId);
    if (paused) {
      setSnapshot([]);
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 text-xs">
        <span className="text-slate-500 tabular-nums">{rendered.length} entries</span>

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
          onClick={() => setAutoScroll((v) => !v)}
          className={`px-2 py-0.5 text-[10px] rounded ${
            autoScroll ? 'text-slate-300' : 'text-slate-600'
          }`}
        >
          Auto-scroll {autoScroll ? 'On' : 'Off'}
        </button>

        <button
          onClick={handleClear}
          className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
        >
          Clear
        </button>
      </div>

      {/* List */}
      <div ref={listRef} className="flex-1 overflow-auto p-2 [&::-webkit-scrollbar]:hidden">
        {rendered.length === 0 ? (
          <div className="flex items-center justify-center h-full text-xs text-slate-600">
            {isLive ? 'No logs emitted yet.' : 'Connect to observe logs.'}
          </div>
        ) : (
          <div className="inline-block min-w-full">
            {rendered.map((entry, i) => (
              <div
                key={`${entry.timestampMs}-${i}`}
                className="flex items-start gap-2 py-0.5 border-b border-slate-800/50 font-mono text-[11px] leading-relaxed min-w-max"
              >
                <span className="text-slate-500 shrink-0 w-28">{fmtTs(entry.timestampMs)}</span>
                <span
                  className={`shrink-0 w-12 text-center text-[10px] font-semibold rounded px-1 uppercase ${
                    entry.level === 'error'
                      ? 'bg-red-900/40 text-red-400'
                      : entry.level === 'warn'
                        ? 'bg-amber-900/40 text-amber-400'
                        : entry.level === 'info'
                          ? 'bg-cyan-900/40 text-cyan-400'
                          : 'bg-slate-800 text-slate-500'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="text-slate-300 truncate">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
