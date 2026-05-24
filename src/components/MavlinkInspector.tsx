import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Pause, Play, Search, Trash2 } from 'lucide-react';
import {
  onConnStatus,
  onMavlinkMessages,
  type ConnStatus,
  type MavlinkMessageEvent,
} from '../services/TauriBridge';

const RATE_WINDOW_MS = 5000;

interface MessageRow {
  key: string;
  name: string;
  messageId: number;
  systemId: number;
  componentId: number;
  count: number;
  rate: number;
  lastSeenMs: number;
  packetSequence: number;
  payload: string;
  recentTimestamps: number[];
}

function messageKey(message: MavlinkMessageEvent) {
  return `${message.messageId}:${message.systemId}:${message.componentId}`;
}

function formatTime(timestampMs: number) {
  const date = new Date(timestampMs);
  const milliseconds = date.getMilliseconds().toString().padStart(3, '0');
  return `${date.toLocaleTimeString()}.${milliseconds}`;
}

export default function MavlinkInspector() {
  const rowsRef = useRef<Map<string, MessageRow>>(new Map());
  const totalRef = useRef(0);
  const pausedRef = useRef(false);
  const selectedKeyRef = useRef<string | null>(null);
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [paused, setPaused] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [connStatus, setConnStatus] = useState<ConnStatus['status']>('DISCONNECTED');

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    selectedKeyRef.current = selectedKey;
  }, [selectedKey]);

  useEffect(() => {
    const unsubs: (() => void)[] = [];

    onConnStatus((status) => {
      setConnStatus(status.status);
    }).then((unsubscribe) => unsubs.push(unsubscribe));

    onMavlinkMessages((messages) => {
      if (pausedRef.current) {
        return;
      }

      const now = Date.now();
      for (const message of messages) {
        const key = messageKey(message);
        const existing = rowsRef.current.get(key);
        const recentTimestamps = [
          ...(existing?.recentTimestamps ?? []),
          now,
        ].filter((timestamp) => now - timestamp <= RATE_WINDOW_MS);

        rowsRef.current.set(key, {
          key,
          name: message.name,
          messageId: message.messageId,
          systemId: message.systemId,
          componentId: message.componentId,
          count: (existing?.count ?? 0) + 1,
          rate: recentTimestamps.length / (RATE_WINDOW_MS / 1000),
          lastSeenMs: message.timestampMs,
          packetSequence: message.packetSequence,
          payload: message.payload,
          recentTimestamps,
        });

        totalRef.current += 1;
      }
    }).then((unsubscribe) => unsubs.push(unsubscribe));

    const timer = window.setInterval(() => {
      const now = Date.now();
      for (const [key, row] of rowsRef.current) {
        const recentTimestamps = row.recentTimestamps.filter(
          (timestamp) => now - timestamp <= RATE_WINDOW_MS
        );
        rowsRef.current.set(key, {
          ...row,
          rate: recentTimestamps.length / (RATE_WINDOW_MS / 1000),
          recentTimestamps,
        });
      }

      const sortedRows = Array.from(rowsRef.current.values()).sort(
        (a, b) => b.lastSeenMs - a.lastSeenMs
      );
      setRows(sortedRows);
      setTotal(totalRef.current);

      if (!selectedKeyRef.current && sortedRows.length > 0) {
        setSelectedKey(sortedRows[0].key);
      }
    }, 150);

    return () => {
      window.clearInterval(timer);
      unsubs.forEach((unsubscribe) => unsubscribe());
    };
  }, []);

  const filteredRows = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) {
      return rows;
    }

    return rows.filter((row) =>
      row.name.toLowerCase().includes(normalizedQuery)
      || row.messageId.toString().includes(normalizedQuery)
      || row.systemId.toString().includes(normalizedQuery)
      || row.componentId.toString().includes(normalizedQuery)
    );
  }, [query, rows]);

  const selectedRow = useMemo(() => {
    return rows.find((row) => row.key === selectedKey) ?? filteredRows[0] ?? null;
  }, [filteredRows, rows, selectedKey]);

  const clearMessages = () => {
    rowsRef.current.clear();
    totalRef.current = 0;
    setRows([]);
    setTotal(0);
    setSelectedKey(null);
  };

  return (
    <div className="fixed inset-0 bg-[#0f172a] text-slate-100 flex flex-col overflow-hidden">
      <header className="h-14 shrink-0 border-b border-slate-700 bg-slate-900 flex items-center justify-between px-4">
        <div className="flex items-center gap-3">
          <Activity className="text-cyan-400" size={22} />
          <div>
            <h1 className="text-sm font-bold tracking-wider">MAVLINK INSPECTOR</h1>
            <div className="text-[11px] text-slate-500 font-mono">
              {connStatus} / {total.toLocaleString()} received / {rows.length} message groups
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label className="relative block">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-56 bg-slate-800 border border-slate-700 rounded pl-7 pr-2 py-1.5 text-xs font-mono text-slate-200 outline-none focus:border-cyan-700"
              placeholder="Filter name, id, sys, comp"
            />
          </label>
          <button
            onClick={() => setPaused((value) => !value)}
            className="h-8 w-8 inline-flex items-center justify-center rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
            title={paused ? 'Resume' : 'Pause'}
          >
            {paused ? <Play size={15} /> : <Pause size={15} />}
          </button>
          <button
            onClick={clearMessages}
            className="h-8 w-8 inline-flex items-center justify-center rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
            title="Clear"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 grid grid-cols-[minmax(520px,1fr)_380px]">
        <section className="min-w-0 min-h-0 overflow-auto border-r border-slate-700">
          <table className="w-full text-xs font-mono border-collapse">
            <thead className="sticky top-0 bg-slate-900 text-slate-400 z-10">
              <tr className="border-b border-slate-700">
                <th className="text-left font-semibold px-3 py-2">Message</th>
                <th className="text-right font-semibold px-3 py-2">ID</th>
                <th className="text-right font-semibold px-3 py-2">Sys</th>
                <th className="text-right font-semibold px-3 py-2">Comp</th>
                <th className="text-right font-semibold px-3 py-2">Count</th>
                <th className="text-right font-semibold px-3 py-2">Hz</th>
                <th className="text-right font-semibold px-3 py-2">Last</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => (
                <tr
                  key={row.key}
                  onClick={() => setSelectedKey(row.key)}
                  className={`cursor-pointer border-b border-slate-800 hover:bg-slate-800/80 ${
                    selectedRow?.key === row.key ? 'bg-cyan-950/60 text-cyan-100' : 'text-slate-300'
                  }`}
                >
                  <td className="px-3 py-2 whitespace-nowrap">{row.name}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{row.messageId}</td>
                  <td className="px-3 py-2 text-right">{row.systemId}</td>
                  <td className="px-3 py-2 text-right">{row.componentId}</td>
                  <td className="px-3 py-2 text-right">{row.count.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right text-cyan-300">{row.rate.toFixed(1)}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{formatTime(row.lastSeenMs)}</td>
                </tr>
              ))}
              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-12 text-center text-slate-500">
                    No MAVLink messages received
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>

        <aside className="min-w-0 min-h-0 flex flex-col bg-slate-950">
          <div className="shrink-0 border-b border-slate-800 p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-500 mb-1">Selected</div>
            <div className="font-mono text-lg text-cyan-300 truncate">
              {selectedRow?.name ?? 'No message'}
            </div>
            {selectedRow && (
              <div className="grid grid-cols-4 gap-2 mt-3 text-xs font-mono">
                <div>
                  <div className="text-slate-500">ID</div>
                  <div>{selectedRow.messageId}</div>
                </div>
                <div>
                  <div className="text-slate-500">SYS</div>
                  <div>{selectedRow.systemId}</div>
                </div>
                <div>
                  <div className="text-slate-500">COMP</div>
                  <div>{selectedRow.componentId}</div>
                </div>
                <div>
                  <div className="text-slate-500">SEQ</div>
                  <div>{selectedRow.packetSequence}</div>
                </div>
              </div>
            )}
          </div>

          <div className="flex-1 min-h-0 overflow-auto p-4">
            <pre className="whitespace-pre-wrap break-words text-[11px] leading-relaxed font-mono text-slate-300">
              {selectedRow?.payload ?? 'Select a message to inspect the latest payload.'}
            </pre>
          </div>
        </aside>
      </main>
    </div>
  );
}
