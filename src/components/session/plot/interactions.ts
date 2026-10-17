import type uPlot from 'uplot';
import type { DragMode, PlotAxisRange, YMode } from '../../../models/plot';
import { MIN_VALUE_X_SPAN, MIN_X_SPAN_S, MIN_Y_SPAN } from './constants';
import { clamp, zoomRange } from './view';

interface InteractionState {
  customX: string;
  paused: boolean;
  yMode: YMode;
  dragMode: DragMode;
}

interface Options {
  state: () => InteractionState;
  trackXRangeInteraction: (range: PlotAxisRange) => void;
  followXWindow: (span: number) => PlotAxisRange;
  onPointerInside: (inside: boolean) => void;
  applyScaleRanges: (plot: uPlot, x: PlotAxisRange | null, y?: PlotAxisRange | null) => void;
  updateCursorOverlay: (plot: uPlot) => void;
}

export interface PlotInteractions {
  cancelPending: () => void;
  dispose: () => void;
}

/** Install chart gestures and return the complete teardown for the plot lifetime. */
export function installPlotInteractions(plot: uPlot, wrapper: HTMLElement, {
  state, trackXRangeInteraction, followXWindow, onPointerInside, applyScaleRanges, updateCursorOverlay,
}: Options): PlotInteractions {
  const over = plot.over;
  let panning = false;
  let panX = false;
  let panY = false;
  let lastClientX = 0;
  let lastClientY = 0;
  let frame: number | null = null;
  let pendingX: PlotAxisRange | null = null;
  let pendingY: PlotAxisRange | null = null;

  const cancelPending = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    pendingX = pendingY = null;
    panning = panX = panY = false;
  };
  const scheduleRanges = (x: PlotAxisRange | null, y: PlotAxisRange | null = null) => {
    if (x) pendingX = x;
    if (y) pendingY = y;
    if ((!pendingX && !pendingY) || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const x = pendingX;
      const y = pendingY;
      pendingX = pendingY = null;
      if (x) trackXRangeInteraction(x);
      applyScaleRanges(plot, x, y);
      updateCursorOverlay(plot);
    });
  };
  const anchorValue = (position: number, axis: 'x' | 'y', pending: PlotAxisRange | null) => {
    const value = plot.posToVal(position, axis);
    const shown = plot.scales[axis];
    if (!pending || shown.min == null || shown.max == null || shown.min === shown.max) return value;
    return pending.min + (value - shown.min) / (shown.max - shown.min) * (pending.max - pending.min);
  };

  const handleWheel = (event: WheelEvent) => {
    if (event.shiftKey) {
      event.preventDefault();
      const scrollContainer = wrapper.closest<HTMLElement>('[data-plot-scroll-container]');
      const scrollDelta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      scrollContainer?.scrollBy({ top: scrollDelta });
      return;
    }

    event.preventDefault();

    const overRect = over.getBoundingClientRect();
    const plotX = clamp(event.clientX - overRect.left, 0, overRect.width);
    const plotY = clamp(event.clientY - overRect.top, 0, overRect.height);

    const inPlotRegion =
      event.clientX >= overRect.left &&
      event.clientX <= overRect.right &&
      event.clientY >= overRect.top &&
      event.clientY <= overRect.bottom;
    const inXAxisRegion =
      event.clientX >= overRect.left &&
      event.clientX <= overRect.right &&
      event.clientY > overRect.bottom;
    const inYAxisRegion =
      event.clientY >= overRect.top &&
      event.clientY <= overRect.bottom &&
      event.clientX < overRect.left;

    const xScale = pendingX ?? plot.scales.x;
    const yScale = pendingY ?? plot.scales.y;
    const factor = event.deltaY < 0 ? 0.85 : 1.15;
    const minXSpan = state().customX ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;

    let nextX: { min: number; max: number; } | null = null;
    let nextY: { min: number; max: number; } | null = null;

    if ((inPlotRegion || inXAxisRegion) && xScale.min != null && xScale.max != null) {
      const anchorX = anchorValue(plotX, 'x', pendingX);
      nextX = zoomRange(xScale.min, xScale.max, anchorX, factor, minXSpan);
    }

    if (
      state().yMode === 'fixed' &&
      (inPlotRegion || inYAxisRegion) &&
      yScale.min != null &&
      yScale.max != null
    ) {
      const anchorY = anchorValue(plotY, 'y', pendingY);
      nextY = zoomRange(yScale.min, yScale.max, anchorY, factor, MIN_Y_SPAN);
    }

    if (nextX && !state().paused) {
      nextX = followXWindow(nextX.max - nextX.min);
    }

    if (inXAxisRegion && nextX) {
      scheduleRanges(nextX);
      return;
    }

    if (inYAxisRegion && nextY) {
      scheduleRanges(null, nextY);
      return;
    }

    scheduleRanges(nextX, nextY);
  };

  const handleMouseDown = (event: MouseEvent) => {
    if (state().dragMode !== 'pan' || event.button !== 0) return;
    panX = state().paused;
    panY = state().yMode === 'fixed';
    if (!panX && !panY) return;

    event.preventDefault();
    panning = true;
    lastClientX = event.clientX;
    lastClientY = event.clientY;
  };

  const handleMouseMove = (event: MouseEvent) => {
    if (!panning) return;

    const xScale = pendingX ?? plot.scales.x;
    const yScale = pendingY ?? plot.scales.y;
    if (xScale.min == null || xScale.max == null) return;

    const width = over.clientWidth || 1;
    const height = over.clientHeight || 1;
    const dxPx = event.clientX - lastClientX;
    const dyPx = event.clientY - lastClientY;
    lastClientX = event.clientX;
    lastClientY = event.clientY;

    let nextX: { min: number; max: number; } | null = null;
    let nextY: { min: number; max: number; } | null = null;

    if (panX) {
      const xSpan = xScale.max - xScale.min;
      const dxValue = (dxPx / width) * xSpan;
      nextX = { min: xScale.min - dxValue, max: xScale.max - dxValue };
    }

    if (
      panY &&
      yScale.min != null &&
      yScale.max != null
    ) {
      const ySpan = yScale.max - yScale.min;
      const dyValue = -(dyPx / height) * ySpan;
      nextY = { min: yScale.min - dyValue, max: yScale.max - dyValue };
    }

    scheduleRanges(nextX, nextY);
  };

  const stopPanning = () => {
    panning = false;
    panX = false;
    panY = false;
  };

  const handleMouseEnter = () => {
    onPointerInside(true);
  };

  const handleMouseLeave = () => {
    onPointerInside(false);
  };

  wrapper.addEventListener('wheel', handleWheel, { passive: false });
  over.addEventListener('mousedown', handleMouseDown);
  over.addEventListener('mouseenter', handleMouseEnter);
  over.addEventListener('mouseleave', handleMouseLeave);
  window.addEventListener('mousemove', handleMouseMove);
  window.addEventListener('mouseup', stopPanning);

  const dispose = () => {
    cancelPending();
    wrapper.removeEventListener('wheel', handleWheel);
    over.removeEventListener('mousedown', handleMouseDown);
    over.removeEventListener('mouseenter', handleMouseEnter);
    over.removeEventListener('mouseleave', handleMouseLeave);
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', stopPanning);
  };
  return { cancelPending, dispose };
}
