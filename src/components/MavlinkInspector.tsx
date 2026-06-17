import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Pause, Play, Search, Trash2, X } from 'lucide-react';
import {
  onConnStatus,
  onMavlinkMessages,
  type ConnStatus,
  type MavlinkMessageEvent,
} from '../services/TauriBridge';

const RATE_WINDOW_MS = 5000;
const MAX_TIMESTAMPS = 5000;
const RATE_DECAY_REFRESH_MS = 250;
const MIN_LIST_WIDTH = 520;
const MIN_DETAIL_WIDTH = 320;
const DEFAULT_DETAIL_WIDTH = 420;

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

interface PayloadLine {
  label: string | null;
  value: string;
}

function messageKey(message: MavlinkMessageEvent) {
  return `${message.messageId}:${message.systemId}:${message.componentId}`;
}

function formatTime(timestampMs: number) {
  const date = new Date(timestampMs);
  const milliseconds = date.getMilliseconds().toString().padStart(3, '0');
  return `${date.toLocaleTimeString()}.${milliseconds}`;
}

function sortMessageRows(rows: MessageRow[]) {
  return rows.sort((a, b) => {
    const nameOrder = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    if (nameOrder !== 0) {
      return nameOrder;
    }

    return a.systemId - b.systemId
      || a.componentId - b.componentId
      || a.messageId - b.messageId;
  });
}

function payloadLines(payload: string | undefined): PayloadLine[] {
  if (!payload) {
    return [];
  }

  const expandedPayload = payload.includes('\n')
    ? payload
    : payload
      .replace(/\{\s*/g, '{\n')
      .replace(/\(\s*/g, '(\n')
      .replace(/,\s*/g, ',\n')
      .replace(/\}\s*\)/g, '}\n)');

  return expandedPayload
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && line !== ')' && line !== '},')
    .map((line) => line.replace(/,$/, ''))
    .map((line) => {
      const separatorIndex = line.indexOf(':');
      if (separatorIndex <= 0) {
        return { label: null, value: line };
      }

      return {
        label: line.slice(0, separatorIndex).trim(),
        value: line.slice(separatorIndex + 1).trim(),
      };
    });
}

export default function MavlinkInspector({ onClose }: { onClose?: () => void }) {
  const mainRef = useRef<HTMLElement | null>(null);
  const rowsRef = useRef<Map<string, MessageRow>>(new Map());
  const totalRef = useRef(0);
  const pausedRef = useRef(false);
  const selectedKeyRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const resizingRef = useRef(false);
  const lastRateRefreshRef = useRef(0);
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [paused, setPaused] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [connStatus, setConnStatus] = useState<ConnStatus['status']>('DISCONNECTED');
  const [detailWidth, setDetailWidth] = useState(DEFAULT_DETAIL_WIDTH);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    selectedKeyRef.current = selectedKey;
  }, [selectedKey]);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      if (!resizingRef.current || !mainRef.current) {
        return;
      }

      const rect = mainRef.current.getBoundingClientRect();
      const maxDetailWidth = Math.max(MIN_DETAIL_WIDTH, rect.width - MIN_LIST_WIDTH);
      const nextWidth = Math.min(
        Math.max(rect.right - event.clientX, MIN_DETAIL_WIDTH),
        maxDetailWidth
      );
      setDetailWidth(nextWidth);
    };

    const stopResize = () => {
      resizingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', stopResize);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', stopResize);
      stopResize();
    };
  }, []);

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

        let recentTimestamps: number[];
        if (existing) {
          recentTimestamps = existing.recentTimestamps.filter(
            (timestamp) => now - timestamp <= RATE_WINDOW_MS
          );
        } else {
          recentTimestamps = [];
        }
        recentTimestamps.push(now);
        if (recentTimestamps.length > MAX_TIMESTAMPS) {
          recentTimestamps = recentTimestamps.slice(-MAX_TIMESTAMPS);
        }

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
      dirtyRef.current = true;
    }).then((unsubscribe) => unsubs.push(unsubscribe));

    let animationFrame = 0;
    const renderFrame = () => {
      const now = Date.now();
      const shouldRefreshRates = now - lastRateRefreshRef.current >= RATE_DECAY_REFRESH_MS;
      let changed = false;

      if (shouldRefreshRates) {
        for (const [key, row] of rowsRef.current) {
          const filtered = row.recentTimestamps.filter(
            (timestamp) => now - timestamp <= RATE_WINDOW_MS
          );
          if (filtered.length !== row.recentTimestamps.length) {
            changed = true;
            const newRate = filtered.length / (RATE_WINDOW_MS / 1000);
            if (newRate !== row.rate || filtered.length !== row.recentTimestamps.length) {
              rowsRef.current.set(key, { ...row, rate: newRate, recentTimestamps: filtered });
            }
          }
        }
        lastRateRefreshRef.current = now;
      }

      if (dirtyRef.current || changed) {
        const sortedRows = sortMessageRows(Array.from(rowsRef.current.values()));
        setRows(sortedRows);
        setTotal(totalRef.current);
        dirtyRef.current = false;

        if (!selectedKeyRef.current && sortedRows.length > 0) {
          setSelectedKey(sortedRows[0].key);
        }
      }

      animationFrame = window.requestAnimationFrame(renderFrame);
    };

    animationFrame = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(animationFrame);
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

  const selectedPayloadLines = useMemo(() => {
    return payloadLines(selectedRow?.payload);
  }, [selectedRow?.payload]);

  const clearMessages = () => {
    rowsRef.current.clear();
    totalRef.current = 0;
    setRows([]);
    setTotal(0);
    setSelectedKey(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#0f172a] text-slate-100 flex flex-col overflow-hidden">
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
          {onClose && (
            <button
              onClick={onClose}
              className="h-8 w-8 inline-flex items-center justify-center rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
              title="Close"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </header>

      <main
        ref={mainRef}
        className="flex-1 min-h-0 grid"
        style={{ gridTemplateColumns: `minmax(${MIN_LIST_WIDTH}px, 1fr) 6px ${detailWidth}px` }}
      >
        <section className="min-w-0 min-h-0 overflow-auto border-r border-slate-700">
          <table className="w-full min-w-[760px] table-fixed text-xs font-mono border-collapse">
            <colgroup>
              <col className="w-[34%]" />
              <col className="w-[8%]" />
              <col className="w-[8%]" />
              <col className="w-[9%]" />
              <col className="w-[13%]" />
              <col className="w-[10%]" />
              <col className="w-[18%]" />
            </colgroup>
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
                  <td className="px-3 py-2 truncate">{row.name}</td>
                  <td className="px-3 py-2 text-right text-slate-400 tabular-nums truncate">{row.messageId}</td>
                  <td className="px-3 py-2 text-right tabular-nums truncate">{row.systemId}</td>
                  <td className="px-3 py-2 text-right tabular-nums truncate">{row.componentId}</td>
                  <td className="px-3 py-2 text-right tabular-nums truncate">{row.count.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right text-cyan-300 tabular-nums truncate">{row.rate.toFixed(1)}</td>
                  <td className="px-3 py-2 text-right text-slate-400 tabular-nums truncate">{formatTime(row.lastSeenMs)}</td>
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

        <div
          className="min-h-0 cursor-col-resize bg-slate-900 hover:bg-cyan-800 active:bg-cyan-700 transition-colors"
          onPointerDown={(event) => {
            event.preventDefault();
            resizingRef.current = true;
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
          }}
          title="Resize details pane"
        />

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

          <div className="flex-1 min-h-0 overflow-auto p-3">
            {selectedPayloadLines.length > 0 ? (
              <div className="font-mono text-[11px] leading-relaxed border border-slate-800">
                {selectedPayloadLines.map((line, index) => (
                  line.label ? (
                    <div
                      key={`${line.label}-${index}`}
                      className="grid grid-cols-[minmax(7rem,36%)_minmax(0,1fr)] border-b border-slate-800 last:border-b-0"
                    >
                      <div className="min-w-0 px-2 py-1 text-slate-500 bg-slate-900/70 break-words whitespace-normal">
                        {line.label}
                      </div>
                      <div className="min-w-0 px-2 py-1 text-slate-200 break-words [overflow-wrap:anywhere] whitespace-normal">
                        {line.value || '-'}
                      </div>
                    </div>
                  ) : (
                    <div
                      key={`${line.value}-${index}`}
                      className="px-2 py-1 border-b border-slate-800 last:border-b-0 bg-slate-900 text-cyan-300 break-words [overflow-wrap:anywhere] whitespace-normal"
                    >
                      {line.value}
                    </div>
                  )
                ))}
              </div>
            ) : (
              <div className="text-[11px] font-mono text-slate-500">
                Select a message to inspect the latest payload.
              </div>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}
