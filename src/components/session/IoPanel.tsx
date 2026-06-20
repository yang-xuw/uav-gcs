import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Pause, Play } from 'lucide-react';
import {
  DEFAULT_MAX_RAW_FRAMES,
  EMPTY_RAW_FRAMES,
  MAX_RAW_FRAMES,
  MIN_RAW_FRAMES,
  useSessionStore,
} from '../../store/useSessionStore';
import type { RawFrameEvent } from '../../services/SessionBridge';
import RawFrameList from './RawFrameList';
import SendComposer from './SendComposer';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COLUMN_GAP_PX = 8;
const MIN_COLUMN_PERCENT = 30;
const MAX_COLUMN_PERCENT = 70;
const DEFAULT_LEFT_PERCENT = 60;
const MIN_TWO_COLUMN_WIDTH = 860;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

// ---------------------------------------------------------------------------
// Toolbar section (RX or TX)
// ---------------------------------------------------------------------------

interface ToolbarSectionProps {
  label: string;
  labelColor: string;
  count: number;
  limit: number;
  autoScroll: boolean;
  onAutoScrollToggle: () => void;
  paused?: boolean;
  onPauseToggle?: () => void;
  displayMode: 'text' | 'hex';
  onDisplayModeChange: (m: 'text' | 'hex') => void;
  onClear: () => void;
  onCommitLimit: (el: HTMLInputElement) => void;
}

function ToolbarSection({
  label,
  labelColor,
  count,
  limit,
  autoScroll,
  onAutoScrollToggle,
  paused,
  onPauseToggle,
  displayMode,
  onDisplayModeChange,
  onClear,
  onCommitLimit,
}: ToolbarSectionProps) {
  return (
    <>
      <span className={`text-[10px] font-semibold uppercase ${labelColor}`}>{label}</span>

      <button
        onClick={onClear}
        className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
      >
        Clear Data
      </button>

      <label className="inline-flex h-6 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500 text-[10px]">
        <span className="font-mono tabular-nums text-slate-300">{count}</span>
        <span>/</span>
        <input
          key={limit}
          type="number"
          min={MIN_RAW_FRAMES}
          max={MAX_RAW_FRAMES}
          step={100}
          defaultValue={limit}
          onBlur={(e) => onCommitLimit(e.currentTarget)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          className="h-4 w-14 appearance-none rounded border border-slate-700 bg-slate-950 px-1 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
      </label>

      <div className="flex-1" />

      <button
        onClick={onAutoScrollToggle}
        className={`rounded px-1.5 py-0.5 text-[10px] ${
          autoScroll ? 'bg-cyan-900/40 text-cyan-300' : 'text-slate-500'
        }`}
        title={autoScroll ? 'Auto-scroll on' : 'Auto-scroll off'}
      >
        Auto
      </button>

      {onPauseToggle && (
        <button
          onClick={onPauseToggle}
          className={`rounded px-1 ${
            paused ? 'bg-amber-900/40 text-amber-300' : 'text-slate-500'
          }`}
          title={paused ? 'Resume' : 'Pause'}
        >
          {paused ? <Play size={12} /> : <Pause size={12} />}
        </button>
      )}

      <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
        <button
          type="button"
          onClick={() => onDisplayModeChange('text')}
          className={`w-9 h-full text-[10px] transition-colors ${
            displayMode === 'text' ? 'bg-slate-700 text-slate-200' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          Text
        </button>
        <button
          type="button"
          onClick={() => onDisplayModeChange('hex')}
          className={`w-9 h-full text-[10px] border-l border-slate-700 transition-colors ${
            displayMode === 'hex' ? 'bg-slate-700 text-slate-200' : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          Hex
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// IoPanel
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

export default function IoPanel({ sessionId }: Props) {
  const rawFrames =
    useSessionStore((s) => s.rawFramesBySession[sessionId] ?? EMPTY_RAW_FRAMES);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const rawFrameLimit =
    useSessionStore((s) => s.rawFrameLimitBySession[sessionId] ?? DEFAULT_MAX_RAW_FRAMES);
  const setRawFrameLimit = useSessionStore((s) => s.setRawFrameLimit);

  const [leftPercent, setLeftPercent] = useState(DEFAULT_LEFT_PERCENT);
  const [isResizingCol, setIsResizingCol] = useState(false);
  const [contentWidth, setContentWidth] = useState(0);

  const [rxPaused, setRxPaused] = useState(false);
  const [rxAutoScroll, setRxAutoScroll] = useState(true);
  const [rxDisplayMode, setRxDisplayMode] = useState<'text' | 'hex'>('text');
  const [rxSnapshot, setRxSnapshot] = useState<RawFrameEvent[] | null>(null);

  const [txAutoScroll, setTxAutoScroll] = useState(true);
  const [txDisplayMode, setTxDisplayMode] = useState<'text' | 'hex'>('text');

  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRxPaused(false);
    setRxAutoScroll(true);
    setRxDisplayMode('text');
    setRxSnapshot(null);
    setTxAutoScroll(true);
    setTxDisplayMode('text');
  }, [sessionId]);

  const rxFrames = useMemo(() => rawFrames.filter((f) => f.direction === 'rx'), [rawFrames]);
  const txFrames = useMemo(() => rawFrames.filter((f) => f.direction === 'tx'), [rawFrames]);

  const showTwoColumns = contentWidth >= MIN_TWO_COLUMN_WIDTH;
  const isLive = status === 'connected' || status === 'ready';

  useEffect(() => {
    if (rxPaused && rxSnapshot === null) setRxSnapshot(rxFrames);
    if (!rxPaused && rxSnapshot !== null) setRxSnapshot(null);
  }, [rxPaused]);

  const rxSource = rxSnapshot ?? rxFrames;

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) { setContentWidth(0); return; }
    const update = () => setContentWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // --- Column divider ---

  const updateColumnSplit = useCallback((clientX: number) => {
    const container = contentRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const w = rect.width - COLUMN_GAP_PX;
    if (w <= 0) return;
    const leftWidth = clientX - rect.left - COLUMN_GAP_PX / 2;
    setLeftPercent(clamp((leftWidth / w) * 100, MIN_COLUMN_PERCENT, MAX_COLUMN_PERCENT));
  }, []);

  const onColPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    (e.target as HTMLDivElement).setPointerCapture(e.pointerId);
    setIsResizingCol(true);
    updateColumnSplit(e.clientX);
  }, [updateColumnSplit]);

  const onColPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!(e.target as HTMLDivElement).hasPointerCapture(e.pointerId)) return;
    updateColumnSplit(e.clientX);
  }, [updateColumnSplit]);

  const onColPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLDivElement;
    if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
    setIsResizingCol(false);
  }, []);

  const onColKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setLeftPercent((cur) => clamp(cur + (e.key === 'ArrowLeft' ? -2 : 2), MIN_COLUMN_PERCENT, MAX_COLUMN_PERCENT));
  }, []);

  // --- Clear ---

  const handleClearRx = useCallback(() => {
    const { rawFramesBySession } = useSessionStore.getState();
    const all = rawFramesBySession[sessionId] ?? [];
    const tx = all.filter((f) => f.direction === 'tx');
    useSessionStore.setState((s) => ({
      rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: tx },
    }));
    if (rxPaused) setRxSnapshot([]);
  }, [sessionId, rxPaused]);

  const handleClearTx = useCallback(() => {
    useSessionStore.setState((s) => {
      const all = s.rawFramesBySession[sessionId] ?? [];
      const rx = all.filter((f) => f.direction === 'rx');
      return { rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: rx } };
    });
  }, [sessionId]);

  const commitRawFrameLimit = useCallback(
    (el: HTMLInputElement) => {
      const v = parseInt(el.value, 10);
      if (Number.isFinite(v)) setRawFrameLimit(sessionId, v);
      else el.value = String(rawFrameLimit);
    },
    [sessionId, setRawFrameLimit, rawFrameLimit],
  );

  // --- Divider ---

  const Divider = (
    <div className="flex items-center self-stretch px-2">
      <div className="h-full w-px bg-slate-700" />
    </div>
  );

  // --- TX panel ---

  const txPanel = (
    <div className="flex flex-col h-full min-h-0 min-w-0">
      <div className="flex-1 min-h-0 overflow-hidden">
        <RawFrameList
          sessionId={sessionId}
          frames={txFrames}
          direction="tx"
          displayMode={txDisplayMode}
          paused={false}
          autoScroll={txAutoScroll}
          emptyLabel={isLive ? 'No TX data sent yet.' : 'Connect to send data.'}
        />
      </div>
      <div className="h-px shrink-0 bg-slate-800" />
      <div className="shrink-0">
        <SendComposer sessionId={sessionId} />
      </div>
    </div>
  );

  // --- Main render ---

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Unified toolbar */}
      <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs">
        <ToolbarSection
          label="RX"
          labelColor="text-cyan-400"
          count={rxSource.length}
          limit={rawFrameLimit}
          autoScroll={rxAutoScroll}
          onAutoScrollToggle={() => setRxAutoScroll((v) => !v)}
          paused={rxPaused}
          onPauseToggle={() => setRxPaused((v) => !v)}
          displayMode={rxDisplayMode}
          onDisplayModeChange={setRxDisplayMode}
          onClear={handleClearRx}
          onCommitLimit={commitRawFrameLimit}
        />

        {Divider}

        <ToolbarSection
          label="TX"
          labelColor="text-amber-400"
          count={txFrames.length}
          limit={rawFrameLimit}
          autoScroll={txAutoScroll}
          onAutoScrollToggle={() => setTxAutoScroll((v) => !v)}
          displayMode={txDisplayMode}
          onDisplayModeChange={setTxDisplayMode}
          onClear={handleClearTx}
          onCommitLimit={commitRawFrameLimit}
        />
      </div>

      {/* Content */}
      <div ref={contentRef} className="flex-1 overflow-hidden">
        {showTwoColumns ? (
          <div className="flex items-stretch h-full">
            <div className="min-w-0 basis-0 overflow-hidden" style={{ flexGrow: leftPercent }}>
              <RawFrameList
                sessionId={sessionId}
                frames={rxSource}
                direction="rx"
                displayMode={rxDisplayMode}
                paused={rxPaused}
                autoScroll={rxAutoScroll}
                emptyLabel={isLive ? 'No RX data observed yet.' : 'Connect to observe traffic.'}
              />
            </div>

            <div
              role="separator"
              aria-label="Resize I/O columns"
              aria-orientation="vertical"
              aria-valuemin={MIN_COLUMN_PERCENT}
              aria-valuemax={MAX_COLUMN_PERCENT}
              aria-valuenow={Math.round(leftPercent)}
              tabIndex={0}
              onPointerDown={onColPointerDown}
              onPointerMove={onColPointerMove}
              onPointerUp={onColPointerUp}
              onPointerCancel={onColPointerUp}
              onDoubleClick={() => setLeftPercent(DEFAULT_LEFT_PERCENT)}
              onKeyDown={onColKeyDown}
              className="group relative z-30 w-2 shrink-0 cursor-col-resize touch-none outline-none"
              title="Drag to resize columns; double-click to reset"
            >
              <div
                className={`mx-auto h-full w-px transition-colors ${
                  isResizingCol
                    ? 'bg-emerald-400'
                    : 'bg-slate-700 group-hover:bg-emerald-500 group-focus-visible:bg-emerald-400'
                }`}
              />
            </div>

            <div className="min-w-0 basis-0 overflow-hidden" style={{ flexGrow: 100 - leftPercent }}>
              {txPanel}
            </div>
          </div>
        ) : (
          <div className="flex flex-col h-full">
            <div className="flex-1 min-h-0 overflow-hidden">
              <RawFrameList
                sessionId={sessionId}
                frames={rxSource}
                direction="rx"
                displayMode={rxDisplayMode}
                paused={rxPaused}
                autoScroll={rxAutoScroll}
                emptyLabel={isLive ? 'No RX data observed yet.' : 'Connect to observe traffic.'}
              />
            </div>
            <div className="h-px shrink-0 bg-slate-800" />
            <div className="flex-1 min-h-0 overflow-hidden">
              {txPanel}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
