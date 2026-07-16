import type { RefObject } from 'react';
import type { SessionLogEntry } from '../../../services/SessionBridge';
import PanelEmptyState from '../shared/PanelEmptyState';

interface Props {
  entries: SessionLogEntry[];
  isLive: boolean;
  listRef: RefObject<HTMLDivElement | null>;
}

function formatTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  const milliseconds = String(date.getMilliseconds()).padStart(3, '0');
  return `${hours}:${minutes}:${seconds}.${milliseconds}`;
}

export default function SessionLogList({ entries, isLive, listRef }: Props) {
  return (
    <div ref={listRef} className="flex-1 overflow-auto p-2 [&::-webkit-scrollbar]:hidden">
      {entries.length === 0 ? (
        <PanelEmptyState>
          {isLive ? 'No logs emitted yet.' : 'Connect to observe logs.'}
        </PanelEmptyState>
      ) : (
        <div className="inline-block min-w-full">
          {entries.map((entry, index) => (
            <div
              key={`${entry.timestampMs}-${index}`}
              className="flex min-w-max items-start gap-2 border-b border-slate-800/50 py-0.5 font-mono text-[11px] leading-relaxed"
            >
              <span className="w-28 shrink-0 text-slate-500">
                {formatTimestamp(entry.timestampMs)}
              </span>
              <span
                className={`w-12 shrink-0 rounded px-1 text-center text-[10px] font-semibold uppercase ${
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
              <span className="truncate text-slate-300">{entry.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

