import { useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_RAW_FRAMES,
  filterRawFramesByPeer,
  useSessionStore,
} from '../../store/useSessionStore';
import type { RawFrameEvent } from '../../services/SessionBridge';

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
// Row component
// ---------------------------------------------------------------------------

function RawFrameRow({ frame }: { frame: RawFrameEvent }) {
  return (
    <div className="flex items-start gap-2 py-0.5 border-b border-slate-800/50 font-mono text-[11px] leading-relaxed min-w-max">
      <span className="text-slate-500 shrink-0 w-28">{fmtTs(frame.timestampMs)}</span>
      <span
        className={`shrink-0 w-8 text-center text-[10px] font-semibold rounded px-1 ${
          frame.direction === 'rx'
            ? 'bg-cyan-900/40 text-cyan-400'
            : 'bg-amber-900/40 text-amber-400'
        }`}
      >
        {frame.direction.toUpperCase()}
      </span>
      <span className="text-slate-500 shrink-0 w-12 text-right tabular-nums">
        {frame.sizeBytes} B
      </span>
      <span className="text-slate-300 truncate max-w-[340px]">
        {frame.textPreview || <span className="text-slate-600 italic">—</span>}
      </span>
      <span className="text-slate-600 text-[10px] truncate max-w-[200px]">
        {frame.hexPreview}
      </span>
      {frame.truncated && (
        <span className="text-amber-500 text-[10px] shrink-0 italic">[truncated]</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function RawConsolePanel({ sessionId }: Props) {
  const allRawFrames = useSessionStore((s) => s.rawFramesBySession[sessionId] ?? EMPTY_RAW_FRAMES);
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const clearRawFrames = useSessionStore((s) => s.clearRawFrames);

  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [direction, setDirection] = useState<'all' | 'rx' | 'tx'>('all');
  // Snapshot stores the *unfiltered* list so filter/direction can still apply while paused.
  const [snapshot, setSnapshot] = useState<RawFrameEvent[] | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const rawFrames = useMemo(
    () => filterRawFramesByPeer(allRawFrames, selectedPeerId),
    [allRawFrames, selectedPeerId],
  );

  // Reset local state when session changes.
  useEffect(() => {
    setPaused(false);
    setAutoScroll(true);
    setDirection('all');
    setSnapshot(null);
  }, [sessionId]);

  // Pause: capture unfiltered snapshot. Resume: discard.
  useEffect(() => {
    if (paused && snapshot === null) {
      setSnapshot(rawFrames);
    }
    if (!paused && snapshot !== null) {
      setSnapshot(null);
    }
  }, [paused]);

  // Auto-scroll.
  useEffect(() => {
    if (!autoScroll || paused) return;
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  });

  const source = snapshot ?? rawFrames;

  const filtered = useMemo(() => {
    if (direction === 'all') return source;
    return source.filter((f) => f.direction === direction);
  }, [source, direction]);

  const handlePause = () => {
    if (paused) {
      setPaused(false);
    } else {
      setPaused(true);
    }
  };

  const handleClear = () => {
    clearRawFrames(sessionId, selectedPeerId);
    if (paused) {
      setSnapshot([]);
    }
  };

  const isLive = status === 'connected' || status === 'ready';

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs">
        <span className="text-slate-500 tabular-nums">{filtered.length} frames</span>

        {/* Direction filter */}
        <div className="flex gap-0.5">
          {(['all', 'rx', 'tx'] as const).map((d) => (
            <button
              key={d}
              onClick={() => setDirection(d)}
              className={`px-2 py-0.5 text-[10px] rounded uppercase ${
                direction === d
                  ? 'bg-slate-700 text-slate-200'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {d === 'all' ? 'All' : d.toUpperCase()}
            </button>
          ))}
        </div>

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
        {filtered.length === 0 ? (
          <div className="flex items-center justify-center h-full text-xs text-slate-600">
            {isLive ? 'No traffic observed yet.' : 'Connect to observe traffic.'}
          </div>
        ) : (
          <div className="inline-block min-w-full">
            {filtered.map((f) => (
              <RawFrameRow key={`${f.frameId}-${f.timestampMs}`} frame={f} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
