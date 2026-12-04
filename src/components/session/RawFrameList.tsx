import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { RawFrameEvent } from '../../models/session';
import { copyText, openContextMenu } from '../../services/contextMenu';
import { rawFrameKey, rawFramesText, selectedConsoleText } from './io/consoleClipboard';
import { RawTextIndex, type FrameSeries, type TextDisplayRow } from './io/RawTextIndex';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ROW_HEIGHT_PX = 24;
const HEADER_HEIGHT_PX = 26;
const OVERSCAN_ROWS = 12;
const FALLBACK_VIEWPORT_HEIGHT = 420;
const HORIZONTAL_SCROLLBAR_GUTTER_PX = 18;
const HORIZONTAL_WHEEL_ANIMATION_MS = 150;
const WHEEL_DELTA_LINE = 1;
const WHEEL_DELTA_PAGE = 2;
const WHEEL_LINE_DELTA_PX = 32;
const DATA_ROW_FIXED_WIDTH_PX = 284;
const HEX_CHAR_WIDTH_PX = 7.3;
const TEXT_CHAR_WIDTH_PX = 7.3;
const MIN_TEXT_CHARS_PER_ROW = 8;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  frames: FrameSeries;
  displayMode: 'text' | 'hex';
  paused: boolean;
  autoScroll: boolean;
  lineTimeoutMs?: number | null;
  emptyLabel: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtTs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const mmm = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

function hasHorizontalOverflow(el: HTMLElement): boolean {
  return el.scrollWidth > el.clientWidth;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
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

function isOverHorizontalScrollbar(el: HTMLElement, clientY: number): boolean {
  const rect = el.getBoundingClientRect();
  const scrollbarHeight = Math.max(
    HORIZONTAL_SCROLLBAR_GUTTER_PX,
    el.offsetHeight - el.clientHeight,
  );
  return clientY >= rect.bottom - scrollbarHeight;
}

function sourceLabel(frame: RawFrameEvent): string {
  return frame.peerId ?? '-';
}

type DisplayRow =
  | { kind: 'hex'; key: string; frame: RawFrameEvent; }
  | { kind: 'text'; key: string; row: TextDisplayRow; };

// ---------------------------------------------------------------------------
// Header / row components
// ---------------------------------------------------------------------------

function RawFrameHeader({
  showHex,
  rowWidth,
}: {
  showHex: boolean;
  rowWidth: number;
}) {
  return (
    <div
      className={`sticky top-0 z-10 flex select-none items-center gap-2 border-b border-slate-800 bg-slate-950/95 font-mono text-xs uppercase leading-none tracking-normal text-slate-500 backdrop-blur ${showHex ? 'w-max min-w-full' : 'min-w-full'
        }`}
      style={{ height: HEADER_HEIGHT_PX, width: showHex ? rowWidth : undefined }}
    >
      <span className="w-28 shrink-0">Time</span>
      <span className="w-12 shrink-0 text-right">Size</span>
      <span className="w-20 shrink-0">Source</span>
      <span className={showHex ? 'shrink-0' : 'min-w-0 flex-1'}>
        {showHex ? 'Hex' : 'Text'}
      </span>
    </div>
  );
}

const HexFrameRow = memo(function HexFrameRow({
  frame,
  top,
  rowWidth,
}: {
  frame: RawFrameEvent;
  top: number;
  rowWidth: number;
}) {
  return (
    <div
      className="absolute left-0 flex w-max min-w-full items-center gap-2 border-b border-slate-800/50 font-mono text-xs leading-none"
      data-raw-frame-key={rawFrameKey(frame)}
      style={{ top, height: ROW_HEIGHT_PX, width: rowWidth }}
    >
      <span className="w-28 shrink-0 select-none text-slate-500">{fmtTs(frame.timestampMs)}</span>
      <span className="w-12 shrink-0 select-none text-right tabular-nums text-slate-500">
        {frame.sizeBytes} B
      </span>
      <span
        className="w-20 shrink-0 select-none truncate text-slate-500"
        title={frame.peerAddr ?? frame.peerId ?? undefined}
      >
        {sourceLabel(frame)}
      </span>
      <span data-console-payload data-console-line-start="true" className="select-text whitespace-pre font-mono text-xs text-slate-300">
        {frame.hexPreview}
      </span>
    </div>
  );
});

const TextFrameRow = memo(function TextFrameRow({
  row,
  top,
}: {
  row: TextDisplayRow;
  top: number;
}) {
  const metadataVisibility = row.showMetadata ? '' : 'invisible';

  return (
    <div
      className="absolute left-0 right-0 flex min-w-0 items-center gap-2 border-b border-slate-800/50 font-mono text-xs leading-none"
      data-raw-frame-key={rawFrameKey(row.frame)}
      style={{ top, height: ROW_HEIGHT_PX }}
    >
      <span className={`w-28 shrink-0 select-none text-slate-500 ${metadataVisibility}`}>
        {fmtTs(row.frame.timestampMs)}
      </span>
      <span
        className={`w-12 shrink-0 select-none text-right tabular-nums text-slate-500 ${metadataVisibility}`}
      >
        {row.sizeBytes} B
      </span>
      <span
        className={`w-20 shrink-0 select-none truncate text-slate-500 ${metadataVisibility}`}
        title={row.showMetadata
          ? row.frame.peerAddr ?? row.frame.peerId ?? undefined
          : undefined}
      >
        {sourceLabel(row.frame)}
      </span>
      <span data-console-payload data-console-line-start={row.showMetadata} data-raw-frame-key={rawFrameKey(row.parts[0]?.frame ?? row.frame)} className="min-w-0 flex-1 select-text whitespace-pre text-slate-300">
        {row.parts.map((part, index) => <span key={index} data-raw-frame-key={rawFrameKey(part.frame)}>{part.text}</span>)}
      </span>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function RawFrameList({
  frames,
  displayMode,
  paused,
  autoScroll,
  lineTimeoutMs = null,
  emptyLabel,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const horizontalScrollRafRef = useRef<number | null>(null);
  const horizontalScrollTargetRef = useRef(0);
  const horizontalWheelLockRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return undefined;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setViewportHeight(entry.contentRect.height);
        setViewportWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return undefined;

    const stopHorizontalAnimation = () => {
      if (horizontalScrollRafRef.current !== null) {
        cancelAnimationFrame(horizontalScrollRafRef.current);
        horizontalScrollRafRef.current = null;
      }
    };

    const animateHorizontalScroll = (deltaPx: number, lockedScrollTop: number) => {
      const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
      const baseTarget =
        horizontalScrollRafRef.current === null
          ? el.scrollLeft
          : horizontalScrollTargetRef.current;
      const target = clamp(baseTarget + deltaPx, 0, maxScrollLeft);
      horizontalScrollTargetRef.current = target;

      stopHorizontalAnimation();

      const startScrollLeft = el.scrollLeft;
      const startTime = performance.now();

      if (startScrollLeft === target) {
        el.scrollTop = lockedScrollTop;
        horizontalWheelLockRef.current = false;
        return;
      }

      const step = (now: number) => {
        const progress = clamp(
          (now - startTime) / HORIZONTAL_WHEEL_ANIMATION_MS,
          0,
          1,
        );
        el.scrollLeft = startScrollLeft + (target - startScrollLeft) * easeOutCubic(progress);
        el.scrollTop = lockedScrollTop;

        if (progress < 1) {
          horizontalScrollRafRef.current = requestAnimationFrame(step);
          return;
        }

        el.scrollLeft = target;
        el.scrollTop = lockedScrollTop;
        horizontalScrollRafRef.current = null;
        horizontalWheelLockRef.current = false;
      };

      horizontalScrollRafRef.current = requestAnimationFrame(step);
    };

    const handleWheel = (event: WheelEvent) => {
      if (!hasHorizontalOverflow(el)) return;

      const overHorizontalScrollbar = isOverHorizontalScrollbar(el, event.clientY);
      const wantsHorizontalScroll =
        event.shiftKey
        || overHorizontalScrollbar
        || Math.abs(event.deltaX) > Math.abs(event.deltaY);

      if (!wantsHorizontalScroll) return;

      event.preventDefault();
      event.stopPropagation();

      const lockedScrollTop = lastScrollTopRef.current;
      horizontalWheelLockRef.current = true;
      animateHorizontalScroll(
        normalizeWheelDelta(event, el.clientWidth || FALLBACK_VIEWPORT_HEIGHT),
        lockedScrollTop,
      );
      setScrollTop(lockedScrollTop);
    };

    const options: AddEventListenerOptions = { capture: true, passive: false };
    el.addEventListener('wheel', handleWheel, options);
    return () => {
      el.removeEventListener('wheel', handleWheel, options);
      stopHorizontalAnimation();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (horizontalScrollRafRef.current !== null) {
        cancelAnimationFrame(horizontalScrollRafRef.current);
      }
    };
  }, []);

  const lastFrame = frames.at(-1);
  const lastFrameKey = lastFrame
    ? `${lastFrame.frameId}:${lastFrame.timestampMs}`
    : '';

  useEffect(() => {
    if (!autoScroll || paused) return undefined;

    const frameId = requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      setScrollTop(el.scrollTop);
    });

    return () => cancelAnimationFrame(frameId);
  }, [autoScroll, paused, frames.length, lastFrameKey]);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const nextScrollTop = horizontalWheelLockRef.current
      ? lastScrollTopRef.current
      : el.scrollTop;

    if (horizontalWheelLockRef.current && el.scrollTop !== nextScrollTop) {
      el.scrollTop = nextScrollTop;
    } else {
      lastScrollTopRef.current = nextScrollTop;
    }

    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      setScrollTop(nextScrollTop);
    });
  }, []);

  const showHex = displayMode === 'hex';
  const maxTextCharsPerRow = Math.max(
    MIN_TEXT_CHARS_PER_ROW,
    Math.floor(
      Math.max(TEXT_CHAR_WIDTH_PX, viewportWidth - DATA_ROW_FIXED_WIDTH_PX)
      / TEXT_CHAR_WIDTH_PX,
    ),
  );
  const textIndex = useMemo(() => new RawTextIndex(), []);
  const displayRows = useMemo(() => {
    if (showHex) {
      // Text layout must not keep an old raw-history snapshot alive in Hex mode.
      textIndex.update([], maxTextCharsPerRow, lineTimeoutMs);
      return {
        length: frames.length,
        slice: (start: number, end: number): DisplayRow[] => frames.slice(start, end).map(frame => ({
          kind: 'hex', key: `${frame.frameId}:${frame.timestampMs}`, frame,
        })),
      };
    }
    textIndex.update(frames, maxTextCharsPerRow, lineTimeoutMs);
    return {
      length: textIndex.length,
      slice: (start: number, end: number): DisplayRow[] => textIndex.rows(start, end).map(row => ({ kind: 'text', key: row.key, row })),
    };
  }, [frames, lineTimeoutMs, maxTextCharsPerRow, showHex, textIndex]);

  const visibleRange = useMemo(() => {
    const visibleHeight = viewportHeight || FALLBACK_VIEWPORT_HEIGHT;
    const visibleCount =
      Math.ceil(visibleHeight / ROW_HEIGHT_PX) + OVERSCAN_ROWS * 2;
    const rowScrollTop = Math.max(0, scrollTop - HEADER_HEIGHT_PX);
    const rawStartIndex =
      Math.floor(rowScrollTop / ROW_HEIGHT_PX) - OVERSCAN_ROWS;
    const maxStartIndex = Math.max(0, displayRows.length - visibleCount);
    const startIndex = Math.min(
      maxStartIndex,
      Math.max(0, rawStartIndex),
    );
    const endIndex = Math.min(displayRows.length, startIndex + visibleCount);

    const visibleRows = displayRows.slice(startIndex, endIndex);
    let estimatedRowWidth = viewportWidth;

    if (showHex) {
      for (const row of visibleRows) {
        if (row.kind !== 'hex') continue;
        estimatedRowWidth = Math.max(
          estimatedRowWidth,
          DATA_ROW_FIXED_WIDTH_PX + row.frame.hexPreview.length * HEX_CHAR_WIDTH_PX,
        );
      }
    }

    return {
      endIndex,
      rowWidth: Math.ceil(estimatedRowWidth),
      startIndex,
      totalHeight: HEADER_HEIGHT_PX + displayRows.length * ROW_HEIGHT_PX,
      visibleRows,
    };
  }, [displayRows, scrollTop, showHex, viewportHeight, viewportWidth]);

  return (
    <div
      ref={listRef}
      onScroll={handleScroll}
      tabIndex={0}
      onCopy={event => {
        const text = selectedConsoleText(event.currentTarget);
        if (text === null) return;
        event.preventDefault();
        event.clipboardData.setData('text/plain', text);
      }}
      onContextMenu={event => {
        const owner = event.currentTarget;
        const selected = selectedConsoleText(owner);
        const key = (event.target as Element).closest<HTMLElement>('[data-raw-frame-key]')?.dataset.rawFrameKey;
        const frame = key ? frames.find(item => rawFrameKey(item) === key) : undefined;
        openContextMenu(event, owner, [
          { id: 'copy-selection', label: 'Copy selected data', disabled: !selected, action: () => copyText(selected ?? '') },
          { id: 'copy-frame', label: 'Copy current frame', disabled: !frame, action: () => copyText(rawFramesText(frame ? [frame] : [], displayMode)) },
          { id: 'copy-all', label: 'Copy all buffered data', separatorBefore: true, disabled: !frames.length, action: () => copyText(rawFramesText(frames, displayMode)) },
        ]);
      }}
      className="plot-scrollbar h-full overflow-auto overscroll-contain px-2 pb-2 pt-0 [scrollbar-gutter:stable]"
    >
      {frames.length === 0 ? (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          {emptyLabel}
        </div>
      ) : (
        <div
          className="relative min-w-full"
          style={{
            height: visibleRange.totalHeight,
            minWidth: showHex ? visibleRange.rowWidth : undefined,
          }}
        >
          <RawFrameHeader showHex={showHex} rowWidth={visibleRange.rowWidth} />
          {visibleRange.visibleRows.map((row, offset) => {
            const top =
              HEADER_HEIGHT_PX + (visibleRange.startIndex + offset) * ROW_HEIGHT_PX;
            return row.kind === 'hex' ? (
              <HexFrameRow
                key={row.key}
                frame={row.frame}
                rowWidth={visibleRange.rowWidth}
                top={top}
              />
            ) : (
              <TextFrameRow key={row.key} row={row.row} top={top} />
            );
          })}
        </div>
      )}
    </div>
  );
}
