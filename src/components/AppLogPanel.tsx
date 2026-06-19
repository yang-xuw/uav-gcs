import { useEffect, useRef } from 'react';
import { useAppLogStore } from '../store/useAppLogStore';

function formatTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const mmm = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

function levelClass(level: string): string {
  switch (level) {
    case 'error':
      return 'bg-red-900/40 text-red-300';
    case 'warn':
      return 'bg-amber-900/40 text-amber-300';
    case 'info':
      return 'bg-cyan-900/40 text-cyan-300';
    default:
      return 'bg-slate-800 text-slate-400';
  }
}

export default function AppLogPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const entries = useAppLogStore((s) => s.entries);
  const clear = useAppLogStore((s) => s.clear);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, entries.length]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[10001] flex h-[360px] w-[min(760px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-950/95 shadow-2xl backdrop-blur-sm">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold uppercase tracking-[0.2em] text-slate-400">
            App Log
          </span>
          <span className="text-[10px] text-slate-600">
            {entries.length} entries
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => clear()}
            className="rounded px-2 py-1 text-[10px] text-slate-500 transition-colors hover:text-slate-300"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded px-2 py-1 text-[10px] text-slate-500 transition-colors hover:text-slate-300"
          >
            Close
          </button>
        </div>
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto p-3 [&::-webkit-scrollbar]:hidden">
        {entries.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-600">
            No software logs collected yet.
          </div>
        ) : (
          <div className="space-y-1">
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="grid grid-cols-[96px_64px_96px_minmax(0,1fr)] items-start gap-2 rounded border border-slate-800/80 bg-slate-900/70 px-3 py-2 font-mono text-[11px]"
              >
                <span className="text-slate-500">{formatTimestamp(entry.timestampMs)}</span>
                <span className={`rounded px-1.5 py-0.5 text-center text-[10px] uppercase ${levelClass(entry.level)}`}>
                  {entry.level}
                </span>
                <span className="truncate text-slate-500">{entry.scope}</span>
                <span className="break-words text-slate-200">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
