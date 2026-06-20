import { useEffect, useRef } from 'react';
import type { RawFrameEvent } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
  frames: RawFrameEvent[];
  direction: 'rx' | 'tx';
  displayMode: 'text' | 'hex';
  paused: boolean;
  autoScroll: boolean;
  emptyLabel: string;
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

function RawFrameRow({
  frame,
  showHex,
}: {
  frame: RawFrameEvent;
  showHex: boolean;
}) {
  const directionColor =
    frame.direction === 'rx'
      ? 'bg-cyan-900/40 text-cyan-400'
      : 'bg-amber-900/40 text-amber-400';

  return (
    <div className="flex items-start gap-2 py-0.5 border-b border-slate-800/50 font-mono text-[11px] leading-relaxed min-w-max">
      <span className="text-slate-500 shrink-0 w-28">{fmtTs(frame.timestampMs)}</span>
      <span
        className={`shrink-0 w-8 text-center text-[10px] font-semibold rounded px-1 ${directionColor}`}
      >
        {frame.direction.toUpperCase()}
      </span>
      <span className="text-slate-500 shrink-0 w-12 text-right tabular-nums">
        {frame.sizeBytes} B
      </span>
      {showHex ? (
        <span className="text-slate-300 break-all font-mono text-[11px]">
          {frame.hexPreview}
        </span>
      ) : (
        <span className="text-slate-300 truncate max-w-[340px]">
          {frame.textPreview || <span className="text-slate-600 italic">—</span>}
        </span>
      )}
      {frame.truncated && (
        <span className="text-amber-500 text-[10px] shrink-0 italic">[truncated]</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RawFrameList({
  sessionId,
  frames,
  direction: _direction,
  displayMode,
  paused,
  autoScroll,
  emptyLabel,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);

  // Reset scroll on session change.
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [sessionId]);

  // Auto-scroll.
  useEffect(() => {
    if (!autoScroll || paused) return;
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  });

  const showHex = displayMode === 'hex';

  return (
    <div
      ref={listRef}
      onWheel={(e) => {
        if (!e.shiftKey) return;
        const el = e.currentTarget;
        if (el.scrollWidth <= el.clientWidth) return;
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }}
      className="h-full overflow-auto p-2 [scrollbar-gutter:stable]"
      style={{
        scrollbarColor: '#475569 #0f172a',
        scrollbarWidth: 'thin',
      }}
    >
      {frames.length === 0 ? (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          {emptyLabel}
        </div>
      ) : (
        <div className="inline-block min-w-full">
          {frames.map((f) => (
            <RawFrameRow
              key={`${f.frameId}-${f.timestampMs}`}
              frame={f}
              showHex={showHex}
            />
          ))}
        </div>
      )}
    </div>
  );
}
