import { save } from '@tauri-apps/plugin-dialog';
import {
  Clipboard,
  Download,
  Pause,
  Play,
  ScrollText,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { saveDiagnosticsLog } from '../services/SessionBridge';
import type { AppLogLevel } from '../services/appPreferences';
import { type AppLogEntry, useAppLogStore } from '../store/useAppLogStore';
import { showToast } from '../store/useToastStore';
import SessionResourceStatus from './SessionResourceStatus';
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

function formatEntries(entries: AppLogEntry[]): string {
  return entries.map((entry) => (
    `${new Date(entry.timestampMs).toISOString()} ${entry.level.toUpperCase().padEnd(5)} [${entry.scope}] ${entry.message}`
  )).join('\n');
}

export default function AppLogPanel() {
  const entries = useAppLogStore((state) => state.entries);
  const clear = useAppLogStore((state) => state.clear);
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<AppLogLevel | 'all'>('all');
  const [paused, setPaused] = useState(false);
  const [pausedEntries, setPausedEntries] = useState<AppLogEntry[]>([]);
  const listRef = useRef<HTMLDivElement | null>(null);

  const sourceEntries = paused ? pausedEntries : entries;
  const filteredEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return sourceEntries.filter((entry) => (
      (level === 'all' || entry.level === level)
      && (!normalizedQuery
        || entry.scope.toLowerCase().includes(normalizedQuery)
        || entry.message.toLowerCase().includes(normalizedQuery))
    ));
  }, [level, query, sourceEntries]);

  useEffect(() => {
    if (paused || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [entries.length, paused]);

  const togglePaused = () => {
    if (!paused) setPausedEntries(entries);
    setPaused((value) => !value);
  };

  const copyVisible = async () => {
    try {
      await navigator.clipboard.writeText(formatEntries(filteredEntries));
      showToast({ tone: 'success', title: 'Diagnostics copied', message: `${filteredEntries.length} entries` });
    } catch (caught) {
      showToast({
        tone: 'error',
        title: 'Could not copy diagnostics',
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  };

  const exportVisible = async () => {
    try {
      const selected = await save({
        title: 'Export Diagnostics',
        defaultPath: `uav-gcs-diagnostics-${new Date().toISOString().slice(0, 10)}.log`,
        filters: [{ name: 'Log file', extensions: ['log', 'txt'] }],
      });
      if (!selected) return;
      await saveDiagnosticsLog(selected, formatEntries(filteredEntries));
      showToast({ tone: 'success', title: 'Diagnostics exported', message: selected });
    } catch (caught) {
      showToast({
        tone: 'error',
        title: 'Could not export diagnostics',
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <PageHeader
        icon={ScrollText}
        title="App Diagnostics"
        description="Frontend, backend, transport, and session events from this run."
        tone="cyan"
        actions={(
          <>
            <span className="text-xs tabular-nums text-slate-500">
              {filteredEntries.length}{filteredEntries.length !== sourceEntries.length ? ` / ${sourceEntries.length}` : ''}
            </span>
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

      <SessionResourceStatus />

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900/55 px-6 py-2.5">
        <label className="flex h-8 min-w-52 flex-1 items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-slate-500 focus-within:border-cyan-700">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search scope or message"
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 outline-none placeholder:text-slate-600"
          />
        </label>
        <select
          value={level}
          onChange={(event) => setLevel(event.target.value as AppLogLevel | 'all')}
          aria-label="Filter diagnostics by level"
          className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-cyan-700"
        >
          <option value="all">All levels</option>
          <option value="debug">Debug</option>
          <option value="info">Info</option>
          <option value="warn">Warning</option>
          <option value="error">Error</option>
        </select>
        <Button size="sm" onClick={togglePaused} icon={paused ? <Play size={13} /> : <Pause size={13} />}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Button size="sm" onClick={() => void copyVisible()} disabled={filteredEntries.length === 0} icon={<Clipboard size={13} />}>
          Copy
        </Button>
        <Button size="sm" onClick={() => void exportVisible()} disabled={filteredEntries.length === 0} icon={<Download size={13} />}>
          Export
        </Button>
      </div>

      {paused && (
        <div className="shrink-0 border-b border-amber-900/40 bg-amber-950/20 px-6 py-1.5 text-[11px] text-amber-300">
          View paused at {pausedEntries.length} entries. Collection continues in the background.
        </div>
      )}

      <div ref={listRef} className="plot-scrollbar min-h-0 flex-1 overflow-auto">
        <div className="flex min-h-full min-w-[680px] flex-col">
          <div className="sticky top-0 z-10 grid shrink-0 grid-cols-[96px_64px_120px_minmax(0,1fr)] gap-3 border-b border-slate-800 bg-slate-900/95 px-6 py-2 text-[10px] font-medium uppercase tracking-wide text-slate-600 backdrop-blur">
            <span>Time</span>
            <span>Level</span>
            <span>Scope</span>
            <span>Message</span>
          </div>
          {filteredEntries.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-600">
              {sourceEntries.length === 0 ? 'No application events have been collected yet.' : 'No diagnostics match the current filters.'}
            </div>
          ) : (
            <div className="space-y-1 px-6 py-3">
              {filteredEntries.map((entry) => (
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
