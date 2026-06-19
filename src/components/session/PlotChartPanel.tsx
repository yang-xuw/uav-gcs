import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { Move, Pause, Play, Trash2, ZoomIn } from 'lucide-react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { ChannelDescriptor, ChannelSample } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DragMode = 'pan' | 'zoom';
export type YMode = 'auto' | 'fixed';
export type TimelineMode = 'runtime-relative' | 'source-relative';

export interface PlotChartConfig {
  id: string;
  selectedChannelKeys: string[];
  height: number;
  paused: boolean;
  dragMode: DragMode;
  yMode: YMode;
  fixedYRange: { min: number; max: number } | null;
}

interface Props {
  sessionId: string;
  config: PlotChartConfig;
  availableChannels: ChannelDescriptor[];
  sampleMap: Record<string, ChannelSample[]>;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  onConfigChange: (next: PlotChartConfig) => void;
  onRemove: () => void;
  clearEpoch: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SERIES_COLORS = ['#22d3ee', '#f59e0b', '#34d399', '#a78bfa', '#f472b6', '#60a5fa'];
const LIVE_WINDOW_S = 5;
const MIN_CHART_HEIGHT = 120;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert timestampMs to session-relative seconds. */
function toRelSec(tsMs: number, startedAtMs: number, mode: TimelineMode): number {
  if (mode === 'source-relative') return tsMs / 1000;
  return (tsMs - startedAtMs) / 1000;
}

/** Build uPlot AlignedData from channel samples. */
function buildAlignedData(
  sampleMap: Record<string, ChannelSample[]>,
  selectedKeys: string[],
  startedAtMs: number,
  mode: TimelineMode,
): uPlot.AlignedData | null {
  if (selectedKeys.length === 0) return null;

  const tsSet = new Set<number>();
  for (const key of selectedKeys) {
    for (const s of sampleMap[key] ?? []) {
      tsSet.add(s.timestampMs);
    }
  }
  if (tsSet.size === 0) return null;
  if (tsSet.size === 1) tsSet.add([...tsSet][0] + 1);
  const sortedTs = [...tsSet].sort((a, b) => a - b);

  const xs = sortedTs.map((t) => toRelSec(t, startedAtMs, mode));

  const series: (number | null)[][] = selectedKeys.map((key) => {
    const samples = sampleMap[key] ?? [];
    const valMap = new Map<number, number>();
    for (const s of samples) {
      // Keep latest value for duplicate timestamps.
      valMap.set(s.timestampMs, s.value);
    }
    return sortedTs.map((t) => {
      const v = valMap.get(t);
      return v !== undefined ? v : null;
    });
  });

  return [xs, ...series] as uPlot.AlignedData;
}

/** Compute the follow-live X window: full extent if < LIVE_WINDOW_S, else latest N seconds. */
function computeLiveWindow(xs: number[]): { min: number; max: number } {
  if (xs.length === 0) return { min: 0, max: LIVE_WINDOW_S };
  const xMin = xs[0];
  const xMax = xs[xs.length - 1];
  const extent = xMax - xMin;
  if (extent < LIVE_WINDOW_S) return { min: xMin, max: xMax };
  return { min: xMax - LIVE_WINDOW_S, max: xMax };
}

/** Auto-scale Y from points in [xMin, xMax]. */
function autoScaleY(plot: uPlot, data: uPlot.AlignedData, xMin: number, xMax: number) {
  const xs = data[0] as number[];
  let dMin = Infinity;
  let dMax = -Infinity;
  for (let i = 1; i < data.length; i++) {
    const ys = data[i] as (number | null)[];
    for (let j = 0; j < xs.length; j++) {
      if (xs[j] < xMin || xs[j] > xMax) continue;
      const v = ys[j];
      if (v != null && v < dMin) dMin = v;
      if (v != null && v > dMax) dMax = v;
    }
  }
  if (dMin === Infinity) return;
  const pad = (dMax - dMin) * 0.1 || 1;
  plot.setScale('y', { min: dMin - pad, max: dMax + pad });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function PlotChartPanel({
  sessionId,
  config,
  availableChannels,
  sampleMap,
  sessionStartedAtMs,
  timelineMode,
  onConfigChange,
  onRemove,
  clearEpoch,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const dataRef = useRef<uPlot.AlignedData | null>(null);
  const followingRef = useRef(true);
  const dragModeRef = useRef(config.dragMode);
  dragModeRef.current = config.dragMode;
  const yModeRef = useRef(config.yMode);
  yModeRef.current = config.yMode;

  const [channelQuery, setChannelQuery] = useState('');

  // Reset following on clearEpoch.
  useEffect(() => {
    followingRef.current = true;
    if (plotRef.current) {
      const empty: uPlot.AlignedData = [[0], ...config.selectedChannelKeys.map(() => [NaN])];
      plotRef.current.setData(empty);
      dataRef.current = empty;
    }
  }, [clearEpoch]);

  // Channel query filter.
  const filteredChannels = useMemo(() => {
    if (!channelQuery.trim()) return availableChannels;
    const q = channelQuery.toLowerCase();
    return availableChannels.filter((ch) => {
      if (ch.displayName.toLowerCase().includes(q)) return true;
      if (ch.channelKey.toLowerCase().includes(q)) return true;
      if (ch.sourceMessageName?.toLowerCase().includes(q)) return true;
      if (ch.sourceFieldKey?.toLowerCase().includes(q)) return true;
      return ch.tags?.some((t) => t.toLowerCase().includes(q)) ?? false;
    });
  }, [availableChannels, channelQuery]);

  const toggleChannel = (key: string) => {
    const keys = config.selectedChannelKeys;
    const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
    onConfigChange({ ...config, selectedChannelKeys: next });
  };

  // Boolean that only flips on the 0↔N boundary.  Used by the creation
  // effect to detect empty→non-empty and non-empty→empty transitions
  // without re-triggering on every new sample (1→2→3…).
  const hasSamples = config.selectedChannelKeys.some(
    (k) => (sampleMap[k]?.length ?? 0) > 0,
  );

  // Build/render uPlot.
  useEffect(() => {
    if (!containerRef.current) return;

    // While paused, preserve the currently frozen view exactly as-is.
    // This also prevents 0→N sample transitions from creating a new plot
    // from live store data until the user explicitly resumes.
    if (config.paused) {
      return;
    }

    if (plotRef.current) {
      plotRef.current.destroy();
      plotRef.current = null;
    }

    if (config.selectedChannelKeys.length === 0) {
      dataRef.current = null;
      return;
    }

    const rect = containerRef.current.getBoundingClientRect();
    const w = Math.max(300, (rect.width || 800) - 48);

    const aligned = buildAlignedData(sampleMap, config.selectedChannelKeys, sessionStartedAtMs, timelineMode);
    if (!aligned) return;

    dataRef.current = aligned;
    followingRef.current = true;

    const seriesOpts: uPlot.Series[] = [
      {},
      ...config.selectedChannelKeys.map((key, i) => {
        const desc = availableChannels.find((c) => c.channelKey === key);
        return {
          label: desc?.displayName ?? key,
          stroke: SERIES_COLORS[i % SERIES_COLORS.length],
          width: 1.5,
          spanGaps: true,
          scale: 'y',
        };
      }),
    ];

    const opts: uPlot.Options = {
      width: w,
      height: config.height,
      cursor: { drag: { x: true, y: true, setScale: false, dist: 0 } },
      select: { show: true, left: 0, top: 0, width: 0, height: 0 },
      legend: { show: false },
      focus: { alpha: 0 },
      hooks: {
        setSelect: [
          (u) => {
            const { left, top, width, height } = u.select;
            if (width === 0 && height === 0) return;
            followingRef.current = false;

            const allowX = u.cursor.drag!.x && width > 0;
            const allowY = u.cursor.drag!.y && height > 0;

            if (dragModeRef.current === 'pan') {
              const sc = u.scales;
              if (allowX && sc.x?.min != null && sc.x?.max != null) {
                const dx = u.posToVal(left + width, 'x') - u.posToVal(left, 'x');
                u.setScale('x', { min: sc.x.min - dx, max: sc.x.max - dx });
              }
              if (allowY && sc.y?.min != null && sc.y?.max != null && yModeRef.current === 'fixed') {
                const dy = u.posToVal(top, 'y') - u.posToVal(top + height, 'y');
                u.setScale('y', { min: sc.y.min - dy, max: sc.y.max - dy });
              }
            } else {
              if (allowX) {
                const xMin = u.posToVal(left, 'x');
                const xMax = u.posToVal(left + width, 'x');
                u.setScale('x', { min: Math.min(xMin, xMax), max: Math.max(xMin, xMax) });
              }
              if (allowY) {
                const yMax = u.posToVal(top, 'y');
                const yMin = u.posToVal(top + height, 'y');
                u.setScale('y', { min: Math.min(yMin, yMax), max: Math.max(yMin, yMax) });
              }
            }
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);

            // Recompute auto Y after X-range change.
            if (yModeRef.current === 'auto' && dataRef.current) {
              const sx = u.scales.x;
              if (sx?.min != null && sx?.max != null) {
                autoScaleY(u, dataRef.current, sx.min, sx.max);
              }
            }
          },
        ],
      },
      axes: [
        {
          stroke: '#475569',
          grid: { stroke: '#1e293b', width: 1 },
          ticks: { stroke: '#475569', width: 1, size: 3 },
          font: '10px monospace',
          size: 24,
          gap: 4,
          values: (_, ticks) => ticks.map((v) => v.toFixed(1) + 's'),
        },
        {
          stroke: '#475569',
          grid: { stroke: '#1e293b', width: 1 },
          ticks: { stroke: '#475569', width: 1, size: 3 },
          font: '10px monospace',
          size: 50,
          gap: 4,
          values: (_, ticks) => ticks.map((v) => {
            if (Math.abs(v) < 1e-9) return '0';
            const s = v.toFixed(2);
            return s.replace(/0+$/, '').replace(/\.$/, '');
          }),
        },
      ],
      series: seriesOpts,
      scales: {
        x: { time: false, auto: false },
        y: { auto: false },
      },
    };

    const plot = new uPlot(opts, aligned, containerRef.current);
    plotRef.current = plot;

    // Initial view via shared live-window rule.
    const xs = aligned[0] as number[];
    const live = computeLiveWindow(xs);
    plot.setScale('x', live);

    if (config.yMode === 'auto') {
      autoScaleY(plot, aligned, live.min, live.max);
    } else if (config.fixedYRange) {
      plot.setScale('y', config.fixedYRange);
    }

    return () => { /* plot destroyed above or by next effect */ };
  }, [config.selectedChannelKeys.join(','), config.height, sessionStartedAtMs, timelineMode, sessionId, hasSamples, config.paused]);

  // Live update: push new samples when not paused.
  useEffect(() => {
    if (config.paused) return;

    const keys = config.selectedChannelKeys;
    if (keys.length === 0) return;

    const plot = plotRef.current;
    const data = dataRef.current;

    const aligned = buildAlignedData(sampleMap, keys, sessionStartedAtMs, timelineMode);

    // No real samples — if plot still exists, destroy it to show empty state.
    if (!aligned || aligned[0].length < 2) {
      if (plot) {
        plot.destroy();
        plotRef.current = null;
        dataRef.current = null;
      }
      return;
    }

    if (!plot || !data) return;

    dataRef.current = aligned;
    plot.setData(aligned, false);

    const xs = aligned[0] as number[];

    if (followingRef.current) {
      const lastX = xs[xs.length - 1];
      const scX = plot.scales.x;
      const width = (scX?.max != null && scX?.min != null) ? scX.max - scX.min : LIVE_WINDOW_S;
      plot.setScale('x', { min: lastX - width, max: lastX });
    }

    // Compute auto Y from the *final* visible X window.
    if (config.yMode === 'auto') {
      const sx = plot.scales.x;
      if (sx?.min != null && sx?.max != null) {
        autoScaleY(plot, aligned, sx.min, sx.max);
      }
    }
  });

  // Y mode toggle effect.
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    if (config.yMode === 'auto') {
      const sx = plot.scales.x;
      const data = dataRef.current;
      if (sx?.min != null && sx?.max != null && data) {
        autoScaleY(plot, data, sx.min, sx.max);
      }
    } else if (config.fixedYRange) {
      plot.setScale('y', config.fixedYRange);
    }
  }, [config.yMode, config.fixedYRange]);

  // --- Handlers ---

  const handleResetZoom = () => {
    followingRef.current = true;
    const plot = plotRef.current;
    const data = dataRef.current;
    if (!plot || !data) return;
    const xs = data[0] as number[];
    if (xs.length === 0) return;
    const live = computeLiveWindow(xs);
    plot.setScale('x', live);

    if (config.yMode === 'auto') {
      autoScaleY(plot, data, live.min, live.max);
    } else if (config.fixedYRange) {
      plot.setScale('y', config.fixedYRange);
    }
  };

  const handlePauseToggle = () => onConfigChange({ ...config, paused: !config.paused });

  const handleDragToggle = () =>
    onConfigChange({ ...config, dragMode: config.dragMode === 'pan' ? 'zoom' : 'pan' });

  const handleYModeToggle = () => {
    if (config.yMode === 'auto') {
      const plot = plotRef.current;
      const sy = plot?.scales.y;
      const range =
        sy && sy.min != null && sy.max != null
          ? { min: sy.min, max: sy.max }
          : { min: -1, max: 1 };
      onConfigChange({ ...config, yMode: 'fixed', fixedYRange: range });
    } else {
      onConfigChange({ ...config, yMode: 'auto', fixedYRange: null });
    }
  };

  // Resize.
  const resizeRef = useRef({ startY: 0, startH: 0, dragging: false });
  const onResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { startY: e.clientY, startH: config.height, dragging: true };
    const onMove = (ev: MouseEvent) => {
      if (!resizeRef.current.dragging) return;
      const dy = ev.clientY - resizeRef.current.startY;
      onConfigChange({ ...config, height: Math.max(MIN_CHART_HEIGHT, resizeRef.current.startH + dy) });
    };
    const onUp = () => {
      resizeRef.current.dragging = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Wheel zoom.
  const onWheel = useCallback(
    (e: React.WheelEvent) => {
      const plot = plotRef.current;
      if (!plot) return;
      e.preventDefault();
      followingRef.current = false;

      const factor = e.deltaY < 0 ? 0.9 : 1.1;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const nearX = my > rect.height - 24;
      const nearY = mx < 50;
      const zoomX = nearX || (!nearX && !nearY);
      const zoomY = (nearY || (!nearX && !nearY)) && yModeRef.current === 'fixed';

      if (zoomX) {
        const cx = plot.posToVal(mx, 'x');
        const sx = plot.scales.x;
        if (sx?.min != null && sx?.max != null) {
          plot.setScale('x', {
            min: cx - (cx - sx.min) * factor,
            max: cx + (sx.max - cx) * factor,
          });
        }
      }
      if (zoomY) {
        const cy = plot.posToVal(my, 'y');
        const sy = plot.scales.y;
        if (sy?.min != null && sy?.max != null) {
          plot.setScale('y', {
            min: cy - (cy - sy.min) * factor,
            max: cy + (sy.max - cy) * factor,
          });
        }
      }

      // Recompute auto Y after wheel X zoom.
      if (yModeRef.current === 'auto' && dataRef.current) {
        const sx = plot.scales.x;
        if (sx?.min != null && sx?.max != null) {
          autoScaleY(plot, dataRef.current, sx.min, sx.max);
        }
      }
    },
    [],
  );

  // --- Render ---

  const selected = config.selectedChannelKeys;

  return (
    <div className="border-b border-slate-800">
      {/* Channel picker toolbar */}
      <div className="flex items-center gap-2 px-3 py-1 bg-slate-900 border-b border-slate-800 text-[10px]">
        <input
          type="text"
          value={channelQuery}
          onChange={(e) => setChannelQuery(e.target.value)}
          placeholder="Search channels..."
          className="w-36 bg-slate-800 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] text-slate-200 focus:outline-none focus:border-emerald-500"
        />
        <div className="flex gap-0.5 flex-wrap max-h-10 overflow-hidden">
          {filteredChannels.slice(0, 30).map((ch) => (
            <button
              key={ch.channelKey}
              onClick={() => toggleChannel(ch.channelKey)}
              className={`px-1.5 py-0.5 rounded text-[10px] truncate max-w-[160px] ${
                selected.includes(ch.channelKey)
                  ? 'bg-slate-800 text-slate-200'
                  : 'text-slate-600 hover:text-slate-400'
              }`}
              title={`${ch.displayName}\n${ch.channelKey}`}
            >
              {ch.displayName}
              {ch.unit && <span className="text-slate-500 ml-0.5">{ch.unit}</span>}
            </button>
          ))}
        </div>

        <div className="flex-1" />

        <button onClick={handleResetZoom} className="text-slate-500 hover:text-slate-300 px-1" title="Reset Zoom">
          ↺
        </button>
        <button
          onClick={handleDragToggle}
          className={`px-1 rounded ${config.dragMode === 'pan' ? 'text-cyan-400' : 'text-slate-500'}`}
          title={config.dragMode === 'pan' ? 'Pan mode' : 'Zoom mode'}
        >
          {config.dragMode === 'pan' ? <Move size={12} /> : <ZoomIn size={12} />}
        </button>
        <button
          onClick={handleYModeToggle}
          className={`px-1 w-9 text-center rounded ${config.yMode === 'auto' ? 'bg-cyan-900/40 text-cyan-400' : 'text-slate-500'}`}
          title="Y-axis mode"
        >
          {config.yMode === 'auto' ? 'Auto' : 'Fix'}
        </button>
        <button
          onClick={handlePauseToggle}
          className={`px-1 rounded ${config.paused ? 'bg-amber-900/40 text-amber-300' : 'text-slate-500'}`}
          title={config.paused ? 'Resume' : 'Pause'}
        >
          {config.paused ? <Pause size={12} /> : <Play size={12} />}
        </button>
        <button onClick={onRemove} className="text-slate-600 hover:text-red-400 px-1" title="Remove chart">
          <Trash2 size={12} />
        </button>
      </div>

      {/* Legend */}
      {selected.length > 0 && (
        <div className="flex gap-3 px-3 py-0.5 bg-slate-900 text-[10px]">
          {selected.map((key, i) => {
            const desc = availableChannels.find((c) => c.channelKey === key);
            return (
              <span key={key} className="flex items-center gap-1 text-slate-400">
                <span
                  className="inline-block w-3 h-0.5 rounded"
                  style={{ backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length] }}
                />
                {desc?.displayName ?? key}
              </span>
            );
          })}
        </div>
      )}

      {/* Chart area */}
      <div ref={containerRef} onWheel={onWheel} className="uplot-container" style={{ minHeight: config.height }}>
        {selected.length === 0 && (
          <div className="flex items-center justify-center text-xs text-slate-600" style={{ height: config.height }}>
            Select channels to plot.
          </div>
        )}
      </div>

      {/* Resize handle */}
      <div
        onMouseDown={onResizeMouseDown}
        className="h-[3px] bg-slate-800 hover:bg-emerald-600 cursor-row-resize transition-colors"
      />
    </div>
  );
}
