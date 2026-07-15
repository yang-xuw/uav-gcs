import { useEffect, useRef } from 'react';
import { ScrollText, Trash2 } from 'lucide-react';
import { useAppLogStore } from '../store/useAppLogStore';
import Button from './ui/Button';
import PageHeader from './ui/PageHeader';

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

export default function AppLogPanel() {
  const entries = useAppLogStore((state) => state.entries);
  const clear = useAppLogStore((state) => state.clear);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries.length]);

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <PageHeader
        icon={ScrollText}
        title="App Diagnostics"
        description="Frontend, backend, transport, and session events from this run."
        tone="cyan"
        actions={(
          <>
            <span className="text-xs tabular-nums text-slate-500">{entries.length} entries</span>
            <Button
              size="sm"
              onClick={clear}
              disabled={entries.length === 0}
              icon={<Trash2 size={13} />}
              className="hover:border-red-800 hover:bg-red-950/20 hover:text-red-300"
            >
              Clear
            </Button>
          </>
        )}
      />

      <div ref={listRef} className="plot-scrollbar min-h-0 flex-1 overflow-auto">
        <div className="flex min-h-full min-w-[680px] flex-col">
          <div className="sticky top-0 z-10 grid shrink-0 grid-cols-[96px_64px_120px_minmax(0,1fr)] gap-3 border-b border-slate-800 bg-slate-900/95 px-6 py-2 text-[10px] font-medium uppercase tracking-wide text-slate-600 backdrop-blur">
            <span>Time</span>
            <span>Level</span>
            <span>Scope</span>
            <span>Message</span>
          </div>
          {entries.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-600">
              No application events have been collected yet.
            </div>
          ) : (
            <div className="space-y-1 px-6 py-3">
              {entries.map((entry) => (
                <div
                  key={entry.id}
                  className="grid grid-cols-[96px_64px_120px_minmax(0,1fr)] items-start gap-3 rounded-lg border border-slate-800/80 bg-slate-900/60 px-3 py-2 font-mono text-[11px]"
                >
                  <span className="text-slate-500">{formatTimestamp(entry.timestampMs)}</span>
                  <span className={`rounded px-1.5 py-0.5 text-center text-[10px] uppercase ${levelClass(entry.level)}`}>
                    {entry.level}
                  </span>
                  <span className="truncate text-slate-500" title={entry.scope}>{entry.scope}</span>
                  <span className="break-words text-slate-200">{entry.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
