import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Move, Pause, Play, Plus, Trash2, X, ZoomIn } from 'lucide-react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  onLogMsg,
} from '../services/TauriBridge';
import {
  subscribe,
  getBuffer,
  getAvailableTypes,
  getFieldNames,
  getGlobalT0,
  getTotalFrames,
  clearBuffer as clearGlobalBuffer,
} from '../services/TelemetryBuffer';

interface ChartConfig {
  id: string;
  messageType: string;
  selectedFields: string[];
  yAuto: boolean;
  height: number;
  paused: boolean;
  dragMode: 'pan' | 'zoom';
}

const SERIES_COLORS = ['#22d3ee', '#f59e0b', '#34d399', '#a78bfa', '#f472b6', '#60a5fa'];

function makeId() {
  return `c-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function getTickDecimals(step: number) {
  if (!Number.isFinite(step) || step <= 0) return 0;

  let scaled = step;
  let decimals = 0;

  while (decimals < 6 && Math.abs(Math.round(scaled) - scaled) > 1e-9) {
    scaled *= 10;
    decimals += 1;
  }

  return decimals;
}

function formatAxisTick(value: number, step: number) {
  const decimals = getTickDecimals(step);
  const text = value.toFixed(decimals);
  const normalized = Math.abs(Number(text)) < 1e-9 ? '0' : text;
  if (!normalized.includes('.')) return normalized;
  return normalized.replace(/0+$/, '').replace(/\.$/, '');
}

// --- PlotChartPanel ---

type AppendFn = (ts: number, allVals: Record<string, number>) => void;

function PlotChartPanel({
  config,
  allMessageTypes,
  allFieldNames,
  globalT0,
  onConfigChange,
  onRemove,
  onReady,
  onDebugLog,
}: {
  config: ChartConfig;
  allMessageTypes: string[];
  allFieldNames: Map<string, string[]>;
  globalT0: number;
  onConfigChange: (c: ChartConfig) => void;
  onRemove: () => void;
  onReady: (id: string, append: AppendFn) => void;
  onDebugLog?: (msg: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const dataRef = useRef<(number[])[] | null>(null);
  const yAutoRef = useRef(config.yAuto);
  yAutoRef.current = config.yAuto;
  const pausedRef = useRef(config.paused);
  pausedRef.current = config.paused;
  const dataBufferRef = useRef<Array<{ ts: number; vals: Record<string, number> }>>([]);
  const savedXRangeRef = useRef<{ min: number; max: number } | null>(null);
  const savedYRangeRef = useRef<{ min: number; max: number } | null>(null);
  const maxBufRef = useRef(60000);
  const dragModeRef = useRef(config.dragMode);
  dragModeRef.current = config.dragMode;
  const fields = config.selectedFields;

  // Cursor tooltip state
  const lastMouseRef = useRef<{ mx: number; my: number } | null>(null);
  const [tooltip, setTooltip] = useState<{
    x: number; y: number; time: number; vals: { label: string; value: number; color: string }[];
  } | null>(null);

  const updateTooltip = useCallback((mx: number, my: number) => {
    const p = plotRef.current;
    const data = p?.data;
    if (!p || !data || data.length < 2 || data[0].length === 0) {
      setTooltip(null);
      return;
    }
    const xVal = p.posToVal(mx, 'x');
    const xs = data[0] as number[];
    let lo = 0, hi = xs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < xVal) lo = mid + 1;
      else hi = mid;
    }
    let idx = lo;
    if (idx > 0 && Math.abs(xs[idx - 1] - xVal) < Math.abs(xs[idx] - xVal)) idx--;
    if (idx >= xs.length) idx = xs.length - 1;
    const time = xs[idx];
    const vals = fields.map((f, i) => ({
      label: f,
      value: (data[i + 1] as number[])?.[idx] ?? NaN,
      color: SERIES_COLORS[i % SERIES_COLORS.length],
    }));
    setTooltip({ x: mx, y: my, time, vals });
  }, [fields]);

  // Seed buffer from global recorder when message type changes
  useEffect(() => {
    if (!config.messageType) return;
    const buf = getBuffer(config.messageType);
    if (buf.length > 0) {
      dataBufferRef.current = buf.map((d) => ({ ts: d.ts, vals: { ...d.vals } }));
      onDebugLog?.(`[plot] seeded ${buf.length} points from global buffer for ${config.messageType}`);
    }
  }, [config.messageType, onDebugLog]);

  // Resize state
  const resizeRef = useRef({ startY: 0, startHeight: 0, dragging: false, currentHeight: 0 });

  const appendData = useCallback((ts: number, allVals: Record<string, number>) => {
    // Always buffer all received fields, even when paused
    dataBufferRef.current.push({ ts, vals: allVals });
    const max = maxBufRef.current;
    if (dataBufferRef.current.length > max) {
      dataBufferRef.current = dataBufferRef.current.slice(-max);
    }
    updateBufLen();

    if (pausedRef.current) return;

    const data = dataRef.current;
    const plot = plotRef.current;
    if (!data || !plot || fields.length === 0) return;

    const relTs = (ts - globalT0) / 1000;
    const vals = fields.map((fn) => allVals[fn] ?? NaN);

    data[0].push(relTs);
    for (let i = 0; i < vals.length; i++) {
      data[i + 1].push(vals[i]);
    }

    if (data[0].length > 60000) {
      for (let i = 0; i < data.length; i++) {
        data[i] = data[i].slice(-60000);
      }
    }

    // Auto-scroll X: follow latest data, keep user's zoom level
    const sc = plot.scales;
    if (sc.x && sc.x.max !== undefined && data[0].length > 0) {
      const lastTs = data[0][data[0].length - 1];
      const range = Math.max(sc.x.max! - sc.x.min!, 0.5);
      plot.setScale('x', { min: lastTs - range, max: lastTs });
    }

    // Y auto-scale
    if (yAutoRef.current) {
      let dataMin = Infinity;
      let dataMax = -Infinity;
      for (let i = 1; i < data.length; i++) {
        for (const v of data[i]) {
          if (v < dataMin) dataMin = v;
          if (v > dataMax) dataMax = v;
        }
      }
      if (dataMin !== Infinity) {
        const pad = (dataMax - dataMin) * 0.1 || 1;
        plot.setScale('y', { min: dataMin - pad, max: dataMax + pad });
      }
    }

    plot.setData(data as uPlot.AlignedData, false);

    if (data[0].length <= 3) {
      const msg = `[uPlot] data #${data[0].length}: t=${relTs.toFixed(2)}s val=${vals.join(',')}`;
      onDebugLog?.(msg);
    }

    // Refresh tooltip with latest data at last known mouse position
    const lm = lastMouseRef.current;
    if (lm) updateTooltip(lm.mx, lm.my);
  }, [fields, fields.length, onDebugLog, updateTooltip]);

  // Register with parent
  useEffect(() => {
    onReady(config.id, appendData);
  }, [config.id, appendData, onReady]);

  // Create/destroy uPlot when fields change
  useEffect(() => {
    if (!containerRef.current || fields.length === 0) {
      if (plotRef.current) {
        plotRef.current.destroy();
        plotRef.current = null;
        dataRef.current = null;
      }
      return;
    }

    onDebugLog?.(`[uPlot] creating chart: fields=[${fields.join(',')}]`);

    // Build seed data from persistent buffer, using relative seconds for X
    const buffer = dataBufferRef.current;
    let seedData: number[][];
    if (buffer.length > 0) {
      const timestamps = buffer.map((e) => (e.ts - globalT0) / 1000);
      const seriesArrays = fields.map((fn) => buffer.map((e) => (e.vals[fn] !== undefined ? e.vals[fn] : NaN)));
      seedData = [timestamps, ...seriesArrays];
    } else {
      seedData = [[0], ...fields.map(() => [NaN])];
    }
    dataRef.current = seedData;

    const rect = containerRef.current.getBoundingClientRect();
    const w = Math.max(200, (rect.width || 800) - 54);
    const h = config.height;

    const opts: uPlot.Options = {
      width: w,
      height: h,
      cursor: {
        drag: { x: config.paused, y: true, setScale: false, dist: 0 },
      },
      select: { show: true, left: 0, top: 0, width: 0, height: 0 },
      legend: { show: false },
      focus: { alpha: 0 },
      hooks: {
        setSelect: [
          (u) => {
            const { left, top, width, height } = u.select;
            const hasSel = width > 0 || height > 0;
            if (!hasSel) return;

            const drag = u.cursor.drag;
            if (!drag) return;

            const allowX = drag.x && width > 0;
            const allowY = drag.y && height > 0;

            if (dragModeRef.current === 'pan') {
              // Pan: shift viewport opposite to drag direction (like dragging paper)
              const sc = u.scales;
              if (allowX && sc.x && sc.x.min != null && sc.x.max != null) {
                const dx = u.posToVal(left + width, 'x') - u.posToVal(left, 'x');
                u.setScale('x', { min: sc.x.min - dx, max: sc.x.max - dx });
              }
              if (allowY && sc.y && sc.y.min != null && sc.y.max != null) {
                // Y axis is inverted (pixel 0 = top = max value), so swap posToVal order
                const dy = u.posToVal(top, 'y') - u.posToVal(top + height, 'y');
                u.setScale('y', { min: sc.y.min - dy, max: sc.y.max - dy });
              }
            } else {
              // Zoom: fit viewport to selection rectangle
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

            // Hide selection rectangle
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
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
          space: 72,
          values: (_u: uPlot, ticks: number[], _axisIdx: number, _space: number, incr: number) =>
            ticks.map((v) => formatAxisTick(v, incr)),
        },
        {
          stroke: '#475569',
          grid: { stroke: '#1e293b', width: 1 },
          ticks: { stroke: '#475569', width: 1, size: 4 },
          font: '10px monospace',
          size: 54,
        },
      ],
      scales: {
        x: {
          min: 0,
          max: 5,
          auto: false,
        },
        y: {
          min: -1,
          max: 1,
          auto: false,
        },
      },
      series: [
        {},
        ...fields.map((f, i) => ({
          label: f,
          stroke: SERIES_COLORS[i % SERIES_COLORS.length],
          width: 1.5,
          points: { show: false },
          scale: 'y',
        })),
      ],
    };

    try {
      if (plotRef.current) plotRef.current.destroy();
      const plot = new uPlot(opts, seedData as uPlot.AlignedData, containerRef.current);
      plotRef.current = plot;

      // Restore saved ranges after field change
      const savedX = savedXRangeRef.current;
      if (savedX) {
        plot.setScale('x', savedX);
        savedXRangeRef.current = null;
      }
      const savedY = savedYRangeRef.current;
      if (savedY) {
        plot.setScale('y', savedY);
        savedYRangeRef.current = null;
      }

      // Wheel zoom handler
      const container = containerRef.current;
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const rect = container.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const factor = e.deltaY > 0 ? 1.15 : 0.87;

        // Use canvas height for hit testing, not container (which may include axis space)
        const chartH = plot.height;
        const chartW = plot.width;
        const nearXAxis = my > chartH - 30;
        const nearYAxis = mx < 54;

        if (nearXAxis && !nearYAxis) {
          zoomAxis(plot, 'x', factor, mx / chartW);
        } else if (nearYAxis && !nearXAxis) {
          zoomAxis(plot, 'y', factor, 1 - my / chartH);
        } else {
          zoomAxis(plot, 'x', factor, mx / chartW);
          zoomAxis(plot, 'y', factor, 1 - my / chartH);
        }
      };
      container.addEventListener('wheel', onWheel, { passive: false });

      // Real-time pan via direct mouse handling (bypass uPlot select for responsiveness)
      let panDragging = false;
      let panStartX = 0;
      let panStartY = 0;
      let panOrigXMin = 0;
      let panOrigXMax = 0;
      let panOrigYMin = 0;
      let panOrigYMax = 0;

      const onPanMouseDown = (e: MouseEvent) => {
        if (dragModeRef.current !== 'pan' || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();

        const sc = plot.scales;
        panStartX = e.clientX;
        panStartY = e.clientY;
        panOrigXMin = sc.x?.min ?? 0;
        panOrigXMax = sc.x?.max ?? 5;
        panOrigYMin = sc.y?.min ?? -1;
        panOrigYMax = sc.y?.max ?? 1;
        panDragging = true;

        const onMove = (ev: MouseEvent) => {
          if (!panDragging) return;
          const dxPx = ev.clientX - panStartX;
          const dyPx = ev.clientY - panStartY;
          const allowX = pausedRef.current; // X pan only when paused

          if (allowX && dxPx !== 0) {
            const dataDx = plot.posToVal(panStartX - container.getBoundingClientRect().left + dxPx, 'x')
                         - plot.posToVal(panStartX - container.getBoundingClientRect().left, 'x');
            plot.setScale('x', { min: panOrigXMin - dataDx, max: panOrigXMax - dataDx });
          }
          if (dyPx !== 0) {
            const relY = panStartY - container.getBoundingClientRect().top;
            const dataDy = plot.posToVal(relY + dyPx, 'y') - plot.posToVal(relY, 'y');
            plot.setScale('y', { min: panOrigYMin - dataDy, max: panOrigYMax - dataDy });
          }
        };

        const onUp = () => {
          panDragging = false;
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
        };

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      };
      container.addEventListener('mousedown', onPanMouseDown, { capture: true });

      (plot as unknown as Record<string, unknown>)._wheelCleanup = () => {
        container.removeEventListener('wheel', onWheel);
        container.removeEventListener('mousedown', onPanMouseDown, { capture: true });
        container.removeEventListener('mousemove', onTooltipMove);
        container.removeEventListener('mouseleave', hideTooltip);
      };

      // Cursor tooltip: show nearest data point values
      const onTooltipMove = (e: MouseEvent) => {
        const rect = container.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        lastMouseRef.current = { mx, my };
        updateTooltip(mx, my);
      };
      const hideTooltip = () => { lastMouseRef.current = null; setTooltip(null); };
      container.addEventListener('mousemove', onTooltipMove);
      container.addEventListener('mouseleave', hideTooltip);

      onDebugLog?.(`[uPlot] chart created OK`);
    } catch (err) {
      onDebugLog?.(`[uPlot] error: ${String(err)}`);
    }

    return () => {
      if (plotRef.current) {
        // Save zoom ranges before React cleanup destroys the plot
        const sc = plotRef.current.scales;
        if (sc.x?.min != null && sc.x?.max != null) {
          savedXRangeRef.current = { min: sc.x.min, max: sc.x.max };
        }
        if (sc.y?.min != null && sc.y?.max != null) {
          savedYRangeRef.current = { min: sc.y.min, max: sc.y.max };
        }
        const p = plotRef.current as unknown as Record<string, unknown>;
        if (typeof p._wheelCleanup === 'function') {
          (p._wheelCleanup as () => void)();
        }
        plotRef.current.destroy();
        plotRef.current = null;
      }
    };
  }, [fields.join(','), onDebugLog]);

  // Update Y scale when yAuto toggles
  useEffect(() => {
    if (!plotRef.current || fields.length === 0) return;
    const plot = plotRef.current;
    if (config.yAuto) {
      const data = dataRef.current;
      if (data) {
        let dataMin = Infinity;
        let dataMax = -Infinity;
        for (let i = 1; i < data.length; i++) {
          for (const v of data[i]) {
            if (!isNaN(v) && v < dataMin) dataMin = v;
            if (!isNaN(v) && v > dataMax) dataMax = v;
          }
        }
        if (dataMin !== Infinity) {
          const pad = (dataMax - dataMin) * 0.1 || 1;
          plot.setScale('y', { min: dataMin - pad, max: dataMax + pad });
        }
      }
    }
    // Fix mode: keep current Y range (user-zoomed or restored)
  }, [config.yAuto, fields.length]);

  // When resuming from pause, replay buffered data into uPlot to fill the gap
  const wasPausedRef = useRef(config.paused);
  useEffect(() => {
    const wasPaused = wasPausedRef.current;
    wasPausedRef.current = config.paused;
    // Only replay on true→false transition
    if (wasPaused && !config.paused && plotRef.current && dataRef.current && fields.length > 0) {
      const plot = plotRef.current;
      const buffer = dataBufferRef.current;
      if (buffer.length > 0) {
        const timestamps = buffer.map((e) => (e.ts - globalT0) / 1000);
        const seriesArrays = fields.map((fn) => buffer.map((e) => (e.vals[fn] !== undefined ? e.vals[fn] : NaN)));
        const newData: number[][] = [timestamps, ...seriesArrays];
        dataRef.current = newData;
        plot.setData(newData as uPlot.AlignedData, false);
      }
    }
  }, [config.paused, fields, globalT0]);

  // Update drag behavior dynamically: x-drag only when paused
  useEffect(() => {
    const plot = plotRef.current;
    const drag = plot?.cursor.drag;
    if (plot && drag) {
      drag.x = config.paused;
      onDebugLog?.(`[drag] mode=${config.dragMode} pause=${config.paused} x=${drag.x}`);
    }
  }, [config.paused, config.dragMode, onDebugLog]);

  // Sync uPlot size when config.height changes externally
  useEffect(() => {
    if (plotRef.current && config.height) {
      plotRef.current.setSize({ width: plotRef.current.width, height: config.height });
    }
  }, [config.height]);

  // Resize drag handler
  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = resizeRef.current;
    r.startY = e.clientY;
    r.startHeight = config.height;
    r.dragging = true;
    r.currentHeight = config.height;

    const onMove = (ev: MouseEvent) => {
      if (!r.dragging) return;
      const dy = ev.clientY - r.startY;
      r.currentHeight = Math.max(100, r.startHeight + dy);
      if (plotRef.current) {
        plotRef.current.setSize({ width: plotRef.current.width, height: r.currentHeight });
      }
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      r.dragging = false;
      onConfigChange({ ...config, height: r.currentHeight });
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };

  // Buffer stats (throttled update)
  const [bufLen, setBufLen] = useState(0);
  const lastBufUpdateRef = useRef(0);
  const updateBufLen = () => {
    const now = Date.now();
    if (now - lastBufUpdateRef.current > 500) {
      setBufLen(dataBufferRef.current.length);
      lastBufUpdateRef.current = now;
    }
  };

  // Max buffer size input
  const [maxDisplay, setMaxDisplay] = useState(() => String(maxBufRef.current));
  const commitMax = () => {
    const n = parseInt(maxDisplay, 10);
    if (n > 0) {
      maxBufRef.current = n;
      setMaxDisplay(String(n));
    } else {
      setMaxDisplay(String(maxBufRef.current));
    }
  };

  // Clear buffer: empties data but preserves current zoom
  const clearBuffer = () => {
    if (config.messageType) {
      clearGlobalBuffer(config.messageType);
    }
    dataBufferRef.current = [];
    setBufLen(0);
    if (plotRef.current && dataRef.current) {
      const empty: number[][] = [[0], ...fields.map(() => [NaN])];
      dataRef.current = empty;
      plotRef.current.setData(empty as uPlot.AlignedData, false);
    }
    onDebugLog?.('[plot] buffer cleared (zoom preserved)');
  };

  // Reset zoom: fit all buffered data with 10% padding, or defaults if empty
  const resetZoom = () => {
    const plot = plotRef.current;
    const buffer = dataBufferRef.current;
    if (!plot || !dataRef.current) return;

    if (buffer.length > 0 && fields.length > 0) {
      const timestamps = buffer.map((e) => (e.ts - globalT0) / 1000);
      const xMin = timestamps[0];
      const xMax = timestamps[timestamps.length - 1];
      const xRange = Math.max(xMax - xMin, 0.5);
      plot.setScale('x', { min: xMax - xRange, max: xMax });

      let dataMin = Infinity;
      let dataMax = -Infinity;
      for (let i = 1; i < dataRef.current.length; i++) {
        for (const v of dataRef.current[i]) {
          if (!isNaN(v) && v < dataMin) dataMin = v;
          if (!isNaN(v) && v > dataMax) dataMax = v;
        }
      }
      if (dataMin !== Infinity) {
        const pad = (dataMax - dataMin) * 0.1 || 1;
        plot.setScale('y', { min: dataMin - pad, max: dataMax + pad });
      }
    } else {
      plot.setScale('x', { min: 0, max: 5 });
      plot.setScale('y', { min: -1, max: 1 });
    }
    savedXRangeRef.current = null;
    savedYRangeRef.current = null;
    onDebugLog?.('[plot] zoom reset');
  };

  const fieldNames = allFieldNames.get(config.messageType) ?? [];

  return (
    <div className="bg-slate-800 rounded-lg overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-2 bg-slate-900 flex-wrap">
        <select
          value={config.messageType}
          onChange={(e) => onConfigChange({ ...config, messageType: e.target.value, selectedFields: [] })}
          className="bg-slate-800 rounded px-2 py-1 text-xs font-mono text-slate-200 outline-none"
        >
          <option value="">Select msg...</option>
          {allMessageTypes.map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
        {fieldNames.map((fn) => {
          const checked = fields.includes(fn);
          return (
            <label
              key={fn}
              className={`text-[10px] px-1.5 py-0.5 rounded cursor-pointer select-none ${
                checked
                  ? 'bg-cyan-900/60 text-cyan-200'
                  : 'bg-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  onConfigChange({
                    ...config,
                    selectedFields: checked ? fields.filter((f) => f !== fn) : [...fields, fn],
                  });
                }}
                className="sr-only"
              />
              {fn}
            </label>
          );
        })}
        <button
          onClick={resetZoom}
          className="text-[10px] px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-200 ml-auto shrink-0"
          title="Reset zoom to fit data"
        >
          ↺
        </button>
        <button
          onClick={() => onConfigChange({ ...config, dragMode: config.dragMode === 'pan' ? 'zoom' : 'pan' })}
          className="text-[10px] px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-200 inline-flex items-center gap-1 shrink-0"
          title={config.dragMode === 'pan' ? 'Drag to pan' : 'Drag to zoom'}
        >
          {config.dragMode === 'pan' ? <Move size={11} /> : <ZoomIn size={11} />}
        </button>
        <button
          onClick={() => onConfigChange({ ...config, yAuto: !config.yAuto })}
          className={`text-[10px] px-1.5 py-0.5 rounded w-9 text-center shrink-0 ${
            config.yAuto
              ? 'bg-cyan-900/60 text-cyan-200'
              : 'text-slate-400 hover:text-slate-200'
          }`}
          title={config.yAuto ? 'Auto-scale Y' : 'Fixed Y range'}
        >
          {config.yAuto ? 'Auto' : 'Fix'}
        </button>
        <button
          onClick={() => onConfigChange({ ...config, paused: !config.paused })}
          className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
            config.paused
              ? 'bg-amber-900/60 text-amber-200'
              : 'text-slate-400 hover:text-slate-200'
          }`}
          title={config.paused ? 'Resume plot' : 'Pause plot'}
        >
          {config.paused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <span className="text-[10px] text-slate-500 font-mono tabular-nums shrink-0">{bufLen}/</span>
        <input
          value={maxDisplay}
          onChange={(e) => setMaxDisplay(e.target.value)}
          onBlur={commitMax}
          onKeyDown={(e) => { if (e.key === 'Enter') commitMax(); }}
          className="w-12 rounded px-1 py-0 text-[10px] text-slate-300 outline-none font-mono bg-slate-800 shrink-0"
          title="Max buffer size"
        />
        <button onClick={clearBuffer} className="text-[10px] px-1.5 py-0.5 rounded text-slate-400 hover:text-red-400 transition-colors shrink-0" title="Clear buffer">
          <Trash2 size={13} />
        </button>
        <button onClick={onRemove} className="text-[10px] px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-200 shrink-0" title="Remove chart">
          <X size={13} />
        </button>
      </div>
      {fields.length === 0 ? (
        <div style={{ height: config.height }} className="flex items-center justify-center text-slate-500 text-sm">
          Select a message type and fields to plot
        </div>
      ) : (
        <div className="relative">
          <div ref={containerRef} className="w-full h-full uplot-dark" />
          <div className="absolute top-1.5 right-1.5 flex flex-wrap gap-x-3 gap-y-0.5 pointer-events-none">
            {fields.map((f, i) => (
              <span key={f} className="text-[10px] font-mono inline-flex items-center gap-1">
                <span
                  className="inline-block w-2.5 h-0.5 rounded-sm shrink-0"
                  style={{ backgroundColor: SERIES_COLORS[i % SERIES_COLORS.length] }}
                />
                <span className="text-slate-300">{f}</span>
              </span>
            ))}
          </div>
          {tooltip && (
            <div
              className="absolute pointer-events-none bg-slate-900/95 border border-slate-600 rounded px-2 py-1 text-[10px] font-mono leading-relaxed shadow-lg z-10 whitespace-nowrap"
              style={{
                left: tooltip.x + 12,
                top: Math.min(tooltip.y - 8, (config.height || 220) - 60),
              }}
            >
              <div className="text-slate-400">t={tooltip.time.toFixed(2)}s</div>
              {tooltip.vals.map((v) => (
                <div key={v.label} className="inline-flex items-center gap-1 ml-2">
                  <span className="inline-block w-2 h-0.5 rounded-sm shrink-0" style={{ backgroundColor: v.color }} />
                  <span className="text-slate-200">{v.value.toFixed(3)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div
        onMouseDown={handleResizeStart}
        className="h-1.5 bg-slate-700 hover:bg-cyan-600 cursor-row-resize transition-colors shrink-0"
        title="Drag to resize"
      />
    </div>
  );
}

function zoomAxis(plot: uPlot, axis: string, factor: number, anchor: number) {
  const sc = plot.scales[axis];
  if (!sc || sc.min === undefined || sc.max === undefined) return;
  const range = sc.max - sc.min;
  const center = sc.min + range * anchor;
  const newMin = center - (center - sc.min) * factor;
  const newMax = center + (sc.max - center) * factor;
  if (newMax - newMin < 1e-9) return;
  plot.setScale(axis, { min: newMin, max: newMax });
}

// --- TelemetryPlot overlay ---

export default function TelemetryPlot({ onClose }: { onClose: () => void }) {
  const [charts, setCharts] = useState<ChartConfig[]>([]);
  const globalT0 = getGlobalT0();
  const [availableTypes, setAvailableTypes] = useState<string[]>(() => [...getAvailableTypes()]);
  const [fieldNames, setFieldNames] = useState<Map<string, string[]>>(() => {
    const m = new Map<string, string[]>();
    for (const t of getAvailableTypes()) {
      m.set(t, [...getFieldNames(t)]);
    }
    return m;
  });
  const [plotLogs, setPlotLogs] = useState<string[]>([]);
  const appendFns = useRef<Map<string, AppendFn>>(new Map());
  const chartsRef = useRef(charts);
  chartsRef.current = charts;
  const totalReceivedRef = useRef(getTotalFrames());

  const addLog = useCallback((msg: string) => {
    setPlotLogs((prev) => [...prev.slice(-199), msg]);
  }, []);

  const addChart = () => {
    setCharts((prev) => [...prev, { id: makeId(), messageType: '', selectedFields: [], yAuto: false, height: 220, paused: false, dragMode: 'pan' }]);
    addLog('[plot] Added chart panel');
  };

  const updateChart = (id: string, cfg: ChartConfig) => {
    setCharts((prev) => prev.map((c) => (c.id === id ? cfg : c)));
    addLog(`[plot] Chart ${id.slice(-4)}: ${cfg.messageType} [${cfg.selectedFields.join(', ')}]`);
  };

  const removeChart = (id: string) => {
    setCharts((prev) => prev.filter((c) => c.id !== id));
    appendFns.current.delete(id);
    addLog(`[plot] Removed chart ${id.slice(-4)}`);
  };

  const handleReady = useCallback((id: string, fn: AppendFn) => {
    appendFns.current.set(id, fn);
  }, []);

  // Subscribe to global buffer for real-time dispatch to charts
  useEffect(() => {
    const unsub = subscribe((frames) => {
      totalReceivedRef.current += frames.length;

      for (const frame of frames) {
        setAvailableTypes((prev) => {
          if (!prev.includes(frame.name)) return [...prev, frame.name];
          return prev;
        });
        setFieldNames((prev) => {
          const existing = prev.get(frame.name);
          if (!existing) {
            const names = getFieldNames(frame.name);
            const next = new Map(prev);
            next.set(frame.name, names);
            return next;
          }
          let changed = false;
          for (const [key] of frame.values) {
            if (!existing.includes(key)) {
              existing.push(key);
              changed = true;
            }
          }
          if (changed) return new Map(prev);
          return prev;
        });
      }

      for (const frame of frames) {
        const allVals: Record<string, number> = {};
        for (const [key, val] of frame.values) {
          allVals[key] = val;
        }
        for (const chart of chartsRef.current) {
          if (chart.messageType !== frame.name) continue;
          const append = appendFns.current.get(chart.id);
          if (append) append(frame.timestampMs, allVals);
        }
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    let cleanup: (() => void) | undefined;
    onLogMsg((msg) => {
      setPlotLogs((prev) => [...prev.slice(-199), msg]);
    }).then((fn) => { cleanup = fn; });
    return () => { if (cleanup) cleanup(); };
  }, []);

  const handleClose = () => {
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[9999] bg-[#0f172a] text-slate-100 flex flex-col overflow-hidden">
      <header className="h-14 shrink-0 border-b border-slate-700 bg-slate-900 flex items-center justify-between px-4">
        <div className="flex items-center gap-3">
          <BarChart3 className="text-emerald-400" size={22} />
          <h1 className="text-sm font-bold tracking-wider text-slate-200">TELEMETRY PLOT</h1>
          <span className="text-[11px] text-slate-500 font-mono">{availableTypes.length} types / {totalReceivedRef.current} frames</span>
        </div>
        <button
          onClick={handleClose}
          className="h-8 w-8 inline-flex items-center justify-center rounded bg-slate-800 hover:bg-slate-700 border border-slate-700"
          title="Close"
        >
          <X size={15} />
        </button>
      </header>

      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-auto p-6">
          <div className="max-w-7xl mx-auto flex flex-col gap-4">
            {charts.map((chart) => (
              <PlotChartPanel
                key={chart.id}
                config={chart}
                allMessageTypes={availableTypes}
                allFieldNames={fieldNames}
                globalT0={globalT0}
                onConfigChange={(cfg) => updateChart(chart.id, cfg)}
                onRemove={() => removeChart(chart.id)}
                onReady={handleReady}
                onDebugLog={addLog}
              />
            ))}
            <button
              onClick={addChart}
              className="py-4 rounded-lg border-2 border-dashed border-slate-700 hover:border-slate-500 text-slate-500 hover:text-slate-300 flex items-center justify-center gap-2 transition-colors"
            >
              <Plus size={18} />
              Add Chart
            </button>
          </div>
        </div>

        <div className="h-40 shrink-0 border-t border-slate-700 bg-slate-900 flex flex-col">
          <div className="flex items-center justify-between px-4 py-1 border-b border-slate-700">
            <span className="text-slate-400 text-[10px] tracking-wider">LOG</span>
            <button onClick={() => setPlotLogs([])} className="text-slate-600 hover:text-slate-400 text-[10px]">CLEAR</button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed [&::-webkit-scrollbar]:hidden">
            {plotLogs.length === 0 ? (
              <span className="text-slate-600">Plot log messages appear here</span>
            ) : (
              plotLogs.map((msg, i) => <div key={i} className="text-slate-400 border-b border-slate-800 last:border-0 py-0.5">{msg}</div>)
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
