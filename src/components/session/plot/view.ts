import type uPlot from 'uplot';
import type { DragMode, PlotAxisRange, PlotViewState } from '../../../models/plot';
import { LIVE_WINDOW_S, MIN_X_SPAN_S } from './constants';

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function cloneRange(range: PlotAxisRange | null | undefined): PlotAxisRange | null {
  return range ? { min: range.min, max: range.max } : null;
}

export function rangesEqual(
  left: PlotAxisRange | null | undefined,
  right: PlotAxisRange | null | undefined,
) {
  if (!left || !right) return !left && !right;
  return left.min === right.min && left.max === right.max;
}

export function viewStatesEqual(left: PlotViewState, right: PlotViewState) {
  return (
    rangesEqual(left.x, right.x) &&
    rangesEqual(left.y, right.y) &&
    left.xManuallyAdjusted === right.xManuallyAdjusted
  );
}

export function computeFullWindow(
  xs: number[],
  minSpan = MIN_X_SPAN_S,
): { min: number; max: number; } {
  if (xs.length === 0) return { min: 0, max: LIVE_WINDOW_S };

  let min = Infinity;
  let max = -Infinity;
  for (const x of xs) {
    if (!Number.isFinite(x)) continue;
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: LIVE_WINDOW_S };
  }
  if (max - min < minSpan) {
    const span = Math.max(Math.abs(min) * 1e-6, minSpan);
    return { min: min - span / 2, max: min + span / 2 };
  }

  return { min, max };
}

export function computeFollowWindow(
  xs: number[],
  span = LIVE_WINDOW_S,
  minSpan = MIN_X_SPAN_S,
): { min: number; max: number; } {
  const safeSpan = Math.max(span, minSpan);
  if (xs.length === 0) return { min: 0, max: safeSpan };

  const first = xs[0];
  const last = xs[xs.length - 1];
  if (last - first <= safeSpan) {
    return {
      min: first,
      max: Math.max(last, first + safeSpan),
    };
  }

  return {
    min: last - safeSpan,
    max: last,
  };
}

export function zoomRange(
  min: number,
  max: number,
  anchor: number,
  factor: number,
  minSpan: number,
): { min: number; max: number; } | null {
  const nextMin = anchor - (anchor - min) * factor;
  const nextMax = anchor + (max - anchor) * factor;
  if (nextMax - nextMin < minSpan) return null;
  return { min: nextMin, max: nextMax };
}

export function configurePlotDrag(plot: uPlot, dragMode: DragMode) {
  const drag = plot.cursor.drag;
  if (!drag) return;

  drag.x = dragMode === 'zoom';
  drag.y = dragMode === 'zoom';
  drag.setScale = false;
  plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
}
