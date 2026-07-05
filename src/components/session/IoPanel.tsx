import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ListEnd, Pause, Play, Trash2, WrapText } from 'lucide-react';
import {
  DEFAULT_MAX_RAW_FRAMES,
  EMPTY_RAW_FRAMES,
  MAX_RAW_FRAMES,
  MIN_RAW_FRAMES,
  filterRawFramesByPeer,
  matchesPeerFilter,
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
const DEFAULT_LEFT_PERCENT = 55;
const MIN_TWO_COLUMN_WIDTH = 860;
const TOOLBAR_SCROLL_CLASS_NAME =
  'plot-scrollbar-horizontal flex h-full items-center gap-3 overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap px-3';
const TOOLBAR_WHEEL_ANIMATION_MS = 150;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
const WHEEL_LINE_DELTA_PX = 32;
const DEFAULT_RX_LINE_TIMEOUT_MS = 100;
const MIN_RX_LINE_TIMEOUT_MS = 1;
const MAX_RX_LINE_TIMEOUT_MS = 60_000;

type DisplayMode = 'text' | 'hex';

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function hasHorizontalOverflow(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth;
}

function easeOutCubic(progress: number): number {
  return 1 - (1 - progress) ** 3;
}

function normalizeWheelDelta(event: WheelEvent, pageDeltaPx: number): number {
  const rawDelta =
    event.deltaX !== 0 && Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;

  if (event.deltaMode === WHEEL_DELTA_LINE) {
    return rawDelta * WHEEL_LINE_DELTA_PX;
  }

  if (event.deltaMode === WHEEL_DELTA_PAGE) {
    return rawDelta * pageDeltaPx;
  }

  return rawDelta;
}

function shouldIgnoreToolbarWheel(target: EventTarget | null): boolean {
  return target instanceof Element
    && Boolean(target.closest('input, textarea, select'));
}

function normalizeRawFrameLimit(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_RAW_FRAMES;
  return clamp(Math.trunc(value), MIN_RAW_FRAMES, MAX_RAW_FRAMES);
}

function splitRawFrames(frames: RawFrameEvent[]) {
  const rx: RawFrameEvent[] = [];
  const tx: RawFrameEvent[] = [];

  for (const frame of frames) {
    if (frame.direction === 'rx') rx.push(frame);
    else tx.push(frame);
  }

  return { rx, tx };
}

// ---------------------------------------------------------------------------
// Shared controls
// ---------------------------------------------------------------------------

interface FrameLimitControlProps {
  label: 'RX' | 'TX';
  totalCount: number;
  limit: number;
  onCommitLimit: (el: HTMLInputElement) => void;
}

function FrameLimitControl({
  label,
  totalCount,
  limit,
  onCommitLimit,
}: FrameLimitControlProps) {
  return (
    <label
      className="inline-flex h-6 items-center gap-1 rounded bg-slate-800 px-1.5 text-[10px] text-slate-500"
      title={`${label} row count / shared frontend raw-frame buffer limit`}
    >
      <span>Frames</span>
      <span className="font-mono tabular-nums text-slate-300">{totalCount}</span>
      <span>/</span>
      <input
        key={limit}
        type="number"
        min={MIN_RAW_FRAMES}
        max={MAX_RAW_FRAMES}
        step={100}
        defaultValue={limit}
        onBlur={(event) => onCommitLimit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="h-4 w-14 appearance-none rounded border border-slate-700 bg-slate-950 px-1 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        aria-label={`${label} raw frame buffer limit`}
      />
    </label>
  );
}

interface SegmentedDisplayModeProps {
  value: DisplayMode;
  onChange: (mode: DisplayMode) => void;
}

function SegmentedDisplayMode({ value, onChange }: SegmentedDisplayModeProps) {
  return (
    <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
      <button
        type="button"
        onClick={() => onChange('text')}
        aria-pressed={value === 'text'}
        className={`h-full w-9 text-[10px] transition-colors ${
          value === 'text'
            ? 'bg-slate-700 text-slate-200'
            : 'text-slate-500 hover:text-slate-300'
        }`}
      >
        Text
      </button>
      <button
        type="button"
        onClick={() => onChange('hex')}
        aria-pressed={value === 'hex'}
        className={`h-full w-9 border-l border-slate-700 text-[10px] transition-colors ${
          value === 'hex'
            ? 'bg-slate-700 text-slate-200'
            : 'text-slate-500 hover:text-slate-300'
        }`}
      >
        Hex
      </button>
    </div>
  );
}

interface PaneToolbarProps {
  label: 'RX' | 'TX';
  autoScroll: boolean;
  onAutoScrollToggle: () => void;
  paused: boolean;
  onPauseToggle: () => void;
  displayMode: DisplayMode;
  onDisplayModeChange: (mode: DisplayMode) => void;
  frameLimitControl: ReactNode;
  lineTimeoutControl?: ReactNode;
}

function PaneToolbar({
  label,
  autoScroll,
  onAutoScrollToggle,
  paused,
  onPauseToggle,
  displayMode,
  onDisplayModeChange,
  frameLimitControl,
  lineTimeoutControl,
}: PaneToolbarProps) {
  return (
    <div className="inline-flex h-7 shrink-0 items-center gap-2 text-[10px]">
      {lineTimeoutControl}

      {frameLimitControl}

      <button
        type="button"
        onClick={onAutoScrollToggle}
        aria-label={`${label} auto-scroll`}
        aria-pressed={autoScroll}
        title={autoScroll ? `${label} auto-scroll on` : `${label} auto-scroll off`}
        className={`rounded px-1 py-0.5 transition-colors ${
          autoScroll
            ? 'bg-cyan-900/40 text-cyan-300'
            : 'text-slate-500 hover:text-slate-300'
        }`}
      >
        <ListEnd size={12} />
      </button>

      <button
        type="button"
        onClick={onPauseToggle}
        aria-label={paused ? `Resume ${label}` : `Pause ${label}`}
        aria-pressed={Boolean(paused)}
        title={paused ? `Resume ${label}` : `Pause ${label}`}
        className={`rounded px-1 py-0.5 transition-colors ${
          paused
            ? 'bg-amber-900/40 text-amber-300'
            : 'text-slate-500 hover:text-slate-300'
        }`}
      >
        {paused ? <Play size={12} /> : <Pause size={12} />}
      </button>

      <SegmentedDisplayMode
        value={displayMode}
        onChange={onDisplayModeChange}
      />
    </div>
  );
}

interface LineTimeoutControlProps {
  enabled: boolean;
  timeoutMs: number;
  onToggle: () => void;
  onCommit: (input: HTMLInputElement) => void;
}

function LineTimeoutControl({
  enabled,
  timeoutMs,
  onToggle,
  onCommit,
}: LineTimeoutControlProps) {
  return (
    <div
      className={`inline-flex h-6 items-center overflow-hidden rounded border transition-colors ${
        enabled
          ? 'border-cyan-800 bg-cyan-950/40'
          : 'border-slate-700 bg-slate-950'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-label="RX timeout line break"
        aria-pressed={enabled}
        title={enabled ? 'Disable RX timeout line break' : 'Enable RX timeout line break'}
        className={`flex h-full w-6 items-center justify-center transition-colors ${
          enabled
            ? 'text-cyan-300'
            : 'text-slate-500 hover:text-slate-300'
        }`}
      >
        <WrapText size={12} />
      </button>
      <input
        key={timeoutMs}
        type="number"
        min={MIN_RX_LINE_TIMEOUT_MS}
        max={MAX_RX_LINE_TIMEOUT_MS}
        step={10}
        defaultValue={timeoutMs}
        disabled={!enabled}
        onBlur={(event) => onCommit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="h-full w-12 appearance-none border-l border-slate-700 bg-transparent px-1 text-right font-mono text-[10px] text-slate-300 outline-none disabled:text-slate-600 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        aria-label="RX line timeout in milliseconds"
        title="Start a new text line after this receive idle time"
      />
      <span className="pr-1 text-[9px] text-slate-500">ms</span>
    </div>
  );
}

interface ClearPaneButtonProps {
  label: 'RX' | 'TX';
  labelClassName: string;
  count: number;
  onClear: () => void;
}

function ClearPaneButton({
  label,
  labelClassName,
  count,
  onClear,
}: ClearPaneButtonProps) {
  return (
    <div className="inline-flex h-6 shrink-0 items-center gap-1.5 text-[10px] text-slate-500">
      <button
        type="button"
        onClick={onClear}
        className="flex h-6 items-center gap-1 rounded px-2 transition-colors hover:text-red-400 focus-visible:outline focus-visible:outline-1 focus-visible:outline-red-400"
        title={`Clear ${label} frame history`}
      >
        <Trash2 size={12} />
        <span>Clear</span>
      </button>
      <span className={`font-semibold ${labelClassName}`}>{label}</span>
      <span className="font-mono tabular-nums text-slate-300">{count}</span>
      <span>rows</span>
    </div>
  );
}

interface ToolbarScrollContainerProps {
  children: ReactNode;
}

function ToolbarScrollContainer({ children }: ToolbarScrollContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const scrollTargetRef = useRef(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;

    const stopAnimation = () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };

    const animateHorizontalScroll = (deltaPx: number) => {
      const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
      const baseTarget =
        scrollRafRef.current === null ? el.scrollLeft : scrollTargetRef.current;
      const target = clamp(baseTarget + deltaPx, 0, maxScrollLeft);
      scrollTargetRef.current = target;

      stopAnimation();

      const startScrollLeft = el.scrollLeft;
      const startTime = performance.now();

      if (startScrollLeft === target) return;

      const step = (now: number) => {
        const progress = clamp(
          (now - startTime) / TOOLBAR_WHEEL_ANIMATION_MS,
          0,
          1,
        );
        el.scrollLeft = startScrollLeft + (target - startScrollLeft) * easeOutCubic(progress);

        if (progress < 1) {
          scrollRafRef.current = requestAnimationFrame(step);
          return;
        }

        el.scrollLeft = target;
        scrollRafRef.current = null;
      };

      scrollRafRef.current = requestAnimationFrame(step);
    };

    const handleWheel = (event: WheelEvent) => {
      if (
        event.ctrlKey
        || shouldIgnoreToolbarWheel(event.target)
        || !hasHorizontalOverflow(el)
      ) {
        return;
      }

      const deltaPx = normalizeWheelDelta(event, el.clientWidth || 1);
      if (deltaPx === 0) return;

      event.preventDefault();
      event.stopPropagation();
      animateHorizontalScroll(deltaPx);
    };

    const options: AddEventListenerOptions = { capture: true, passive: false };
    el.addEventListener('wheel', handleWheel, options);
    return () => {
      el.removeEventListener('wheel', handleWheel, options);
      stopAnimation();
    };
  }, []);

  return (
    <div ref={containerRef} className={TOOLBAR_SCROLL_CLASS_NAME}>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// IoPanel
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

export default function IoPanel({ sessionId }: Props) {
  const allRawFrames =
    useSessionStore((s) => s.rawFramesBySession[sessionId] ?? EMPTY_RAW_FRAMES);
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const rawFrameLimit =
    useSessionStore((s) => s.rawFrameLimitBySession[sessionId] ?? DEFAULT_MAX_RAW_FRAMES);
  const setRawFrameLimit = useSessionStore((s) => s.setRawFrameLimit);

  const [leftPercent, setLeftPercent] = useState(DEFAULT_LEFT_PERCENT);
  const [isResizingCol, setIsResizingCol] = useState(false);
  const [contentWidth, setContentWidth] = useState(0);

  const [rxPaused, setRxPaused] = useState(false);
  const [rxAutoScroll, setRxAutoScroll] = useState(true);
  const [rxDisplayMode, setRxDisplayMode] = useState<DisplayMode>('text');
  const [rxSnapshot, setRxSnapshot] = useState<RawFrameEvent[] | null>(null);
  const [rxLineTimeoutEnabled, setRxLineTimeoutEnabled] = useState(false);
  const [rxLineTimeoutMs, setRxLineTimeoutMs] = useState(DEFAULT_RX_LINE_TIMEOUT_MS);

  const [txAutoScroll, setTxAutoScroll] = useState(true);
  const [txDisplayMode, setTxDisplayMode] = useState<DisplayMode>('text');
  const [txPaused, setTxPaused] = useState(false);
  const [txSnapshot, setTxSnapshot] = useState<RawFrameEvent[] | null>(null);

  const contentRef = useRef<HTMLDivElement>(null);

  const rawFrames = useMemo(
    () => filterRawFramesByPeer(allRawFrames, selectedPeerId),
    [allRawFrames, selectedPeerId],
  );
  const { rx: rxFrames, tx: txFrames } = useMemo(
    () => splitRawFrames(rawFrames),
    [rawFrames],
  );
  const rxSource = rxSnapshot ?? rxFrames;
  const txSource = txSnapshot ?? txFrames;
  const showTwoColumns = contentWidth >= MIN_TWO_COLUMN_WIDTH;
  const isLive = status === 'connected' || status === 'ready';

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) {
      setContentWidth(0);
      return undefined;
    }
    const update = () => setContentWidth(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toggleRxPause = useCallback(() => {
    setRxPaused((paused) => {
      if (paused) {
        setRxSnapshot(null);
        return false;
      }

      setRxSnapshot(rxFrames);
      return true;
    });
  }, [rxFrames]);

  const toggleTxPause = useCallback(() => {
    setTxPaused((paused) => {
      if (paused) {
        setTxSnapshot(null);
        return false;
      }

      setTxSnapshot(txFrames);
      return true;
    });
  }, [txFrames]);

  // --- Column divider ---

  const updateColumnSplit = useCallback((clientX: number) => {
    const container = contentRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const width = rect.width - COLUMN_GAP_PX;
    if (width <= 0) return;
    const leftWidth = clientX - rect.left - COLUMN_GAP_PX / 2;
    setLeftPercent(clamp((leftWidth / width) * 100, MIN_COLUMN_PERCENT, MAX_COLUMN_PERCENT));
  }, []);

  const onColPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsResizingCol(true);
    updateColumnSplit(event.clientX);
  }, [updateColumnSplit]);

  const onColPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    updateColumnSplit(event.clientX);
  }, [updateColumnSplit]);

  const onColPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsResizingCol(false);
  }, []);

  const onColKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    setLeftPercent((cur) =>
      clamp(cur + (event.key === 'ArrowLeft' ? -2 : 2), MIN_COLUMN_PERCENT, MAX_COLUMN_PERCENT),
    );
  }, []);

  // --- Shared actions ---

  const handleClearRx = useCallback(() => {
    useSessionStore.setState((s) => {
      const all = s.rawFramesBySession[sessionId] ?? [];
      const retained = all.filter((frame) =>
        frame.direction !== 'rx' || !matchesPeerFilter(frame.peerId, selectedPeerId),
      );
      return { rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: retained } };
    });
    if (rxPaused) setRxSnapshot([]);
  }, [sessionId, selectedPeerId, rxPaused]);

  const handleClearTx = useCallback(() => {
    useSessionStore.setState((s) => {
      const all = s.rawFramesBySession[sessionId] ?? [];
      const retained = all.filter((frame) =>
        frame.direction !== 'tx' || !matchesPeerFilter(frame.peerId, selectedPeerId),
      );
      return { rawFramesBySession: { ...s.rawFramesBySession, [sessionId]: retained } };
    });
    if (txPaused) setTxSnapshot([]);
  }, [sessionId, selectedPeerId, txPaused]);

  const commitRawFrameLimit = useCallback(
    (el: HTMLInputElement) => {
      const rawValue = Number(el.value);
      const nextLimit = normalizeRawFrameLimit(rawValue);
      el.value = String(nextLimit);
      if (nextLimit !== rawFrameLimit) setRawFrameLimit(sessionId, nextLimit);
    },
    [sessionId, setRawFrameLimit, rawFrameLimit],
  );

  const commitRxLineTimeout = useCallback((input: HTMLInputElement) => {
    const rawValue = Number(input.value);
    const nextValue = Number.isFinite(rawValue)
      ? clamp(
          Math.trunc(rawValue),
          MIN_RX_LINE_TIMEOUT_MS,
          MAX_RX_LINE_TIMEOUT_MS,
        )
      : DEFAULT_RX_LINE_TIMEOUT_MS;
    input.value = String(nextValue);
    setRxLineTimeoutMs(nextValue);
  }, []);

  // --- Pane render helpers ---

  const rxPane = (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        <RawFrameList
          key={`${sessionId}:rx:${selectedPeerId ?? 'all'}`}
          frames={rxSource}
          displayMode={rxDisplayMode}
          paused={rxPaused}
          autoScroll={rxAutoScroll}
          lineTimeoutMs={rxLineTimeoutEnabled ? rxLineTimeoutMs : null}
          emptyLabel={isLive ? 'No RX data observed yet.' : 'Connect to observe traffic.'}
        />
      </div>
    </div>
  );

  const txPanel = (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        <RawFrameList
          key={`${sessionId}:tx:${selectedPeerId ?? 'all'}`}
          frames={txSource}
          displayMode={txDisplayMode}
          paused={txPaused}
          autoScroll={txAutoScroll}
          emptyLabel={isLive ? 'No TX data sent yet.' : 'Connect to send data.'}
        />
      </div>
      <div className="h-px shrink-0 bg-slate-800" />
      <div className="shrink-0">
        <SendComposer key={`${sessionId}:composer`} sessionId={sessionId} />
      </div>
    </div>
  );

  const clearRxButton = (
    <ClearPaneButton
      label="RX"
      labelClassName="text-cyan-400"
      count={rxSource.length}
      onClear={handleClearRx}
    />
  );

  const clearTxButton = (
    <ClearPaneButton
      label="TX"
      labelClassName="text-amber-400"
      count={txSource.length}
      onClear={handleClearTx}
    />
  );

  const rxToolbar = (
    <PaneToolbar
      label="RX"
      autoScroll={rxAutoScroll}
      onAutoScrollToggle={() => setRxAutoScroll((v) => !v)}
      paused={rxPaused}
      onPauseToggle={toggleRxPause}
      displayMode={rxDisplayMode}
      onDisplayModeChange={setRxDisplayMode}
      frameLimitControl={(
        <FrameLimitControl
          label="RX"
          totalCount={rxSource.length}
          limit={rawFrameLimit}
          onCommitLimit={commitRawFrameLimit}
        />
      )}
      lineTimeoutControl={rxDisplayMode === 'text' ? (
        <LineTimeoutControl
          enabled={rxLineTimeoutEnabled}
          timeoutMs={rxLineTimeoutMs}
          onToggle={() => setRxLineTimeoutEnabled((enabled) => !enabled)}
          onCommit={commitRxLineTimeout}
        />
      ) : undefined}
    />
  );

  const txToolbar = (
    <PaneToolbar
      label="TX"
      autoScroll={txAutoScroll}
      onAutoScrollToggle={() => setTxAutoScroll((v) => !v)}
      paused={txPaused}
      onPauseToggle={toggleTxPause}
      displayMode={txDisplayMode}
      onDisplayModeChange={setTxDisplayMode}
      frameLimitControl={(
        <FrameLimitControl
          label="TX"
          totalCount={txSource.length}
          limit={rawFrameLimit}
          onCommitLimit={commitRawFrameLimit}
        />
      )}
    />
  );

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <div className="h-9 shrink-0 border-b border-slate-800 bg-slate-900 text-xs">
        {showTwoColumns ? (
          <div className="flex h-full items-stretch">
            <div className="min-w-0 basis-0" style={{ flexGrow: leftPercent }}>
              <ToolbarScrollContainer>
                {clearRxButton}
                <div className="min-w-6 flex-1" />
                {rxToolbar}
              </ToolbarScrollContainer>
            </div>

            <div className="flex w-2 shrink-0 items-center justify-center self-stretch">
              <div className="h-full w-px bg-slate-700" />
            </div>

            <div className="min-w-0 basis-0" style={{ flexGrow: 100 - leftPercent }}>
              <ToolbarScrollContainer>
                {clearTxButton}
                <div className="min-w-6 flex-1" />
                {txToolbar}
              </ToolbarScrollContainer>
            </div>
          </div>
        ) : (
          <ToolbarScrollContainer>
            {clearRxButton}
            <div className="min-w-6 flex-1" />
            {rxToolbar}
            <div className="h-6 w-px shrink-0 bg-slate-800" />
            {clearTxButton}
            <div className="min-w-6 flex-1" />
            {txToolbar}
          </ToolbarScrollContainer>
        )}
      </div>

      <div ref={contentRef} className="min-h-0 flex-1 overflow-hidden">
        {showTwoColumns ? (
          <div className="flex h-full items-stretch">
            <div className="min-w-0 basis-0 overflow-hidden" style={{ flexGrow: leftPercent }}>
              {rxPane}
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
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1 overflow-hidden">{rxPane}</div>
            <div className="h-px shrink-0 bg-slate-800" />
            <div className="min-h-0 flex-1 overflow-hidden">{txPanel}</div>
          </div>
        )}
      </div>
    </div>
  );
}
