import type uPlot from 'uplot';
import type { DragMode, PlotAxisRange, YMode } from '../../../models/plot';
import { MIN_VALUE_X_SPAN, MIN_X_SPAN_S, MIN_Y_SPAN } from './constants';
import { getPrimaryXs } from './data';
import { clamp, computeFollowWindow, zoomRange } from './view';

interface InteractionState {
  customX: string;
  paused: boolean;
  yMode: YMode;
  dragMode: DragMode;
  indexedTimeMode: boolean;
  data: uPlot.AlignedData | null;
}

interface Options {
  state: () => InteractionState;
  trackCustomXRangeInteraction: (range: PlotAxisRange) => void;
  onPointerInside: (inside: boolean) => void;
  applyScaleRanges: (plot: uPlot, x: PlotAxisRange | null, y?: PlotAxisRange | null) => void;
  updateCursorOverlay: (plot: uPlot) => void;
}

/** Install chart gestures and return the complete teardown for the plot lifetime. */
export function installPlotInteractions(plot: uPlot, wrapper: HTMLElement, {
  state, trackCustomXRangeInteraction, onPointerInside, applyScaleRanges, updateCursorOverlay,
}: Options): () => void {
  const over = plot.over;
  let panning = false;
  let panX = false;
  let panY = false;
  let lastClientX = 0;
  let lastClientY = 0;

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

    const xScale = plot.scales.x;
    const yScale = plot.scales.y;
    const factor = event.deltaY < 0 ? 0.85 : 1.15;
    const minXSpan = state().customX ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;

    let nextX: { min: number; max: number; } | null = null;
    let nextY: { min: number; max: number; } | null = null;

    if ((inPlotRegion || inXAxisRegion) && xScale.min != null && xScale.max != null) {
      const anchorX = plot.posToVal(plotX, 'x');
      nextX = zoomRange(xScale.min, xScale.max, anchorX, factor, minXSpan);
    }

    if (
      state().yMode === 'fixed' &&
      (inPlotRegion || inYAxisRegion) &&
      yScale.min != null &&
      yScale.max != null
    ) {
      const anchorY = plot.posToVal(plotY, 'y');
      nextY = zoomRange(yScale.min, yScale.max, anchorY, factor, MIN_Y_SPAN);
    }

    if (nextX && !state().paused) {
      const facetedX =
        Boolean(state().customX) || state().indexedTimeMode;
      const data = state().data;
      const xs = data ? getPrimaryXs(data, facetedX) : [];
      nextX = computeFollowWindow(xs ?? [], nextX.max - nextX.min, minXSpan);
    }

    if (inXAxisRegion && nextX) {
      trackCustomXRangeInteraction(nextX);
      applyScaleRanges(plot, nextX);
      updateCursorOverlay(plot);
      return;
    }

    if (inYAxisRegion && nextY) {
      applyScaleRanges(plot, null, nextY);
      updateCursorOverlay(plot);
      return;
    }

    if (nextX) trackCustomXRangeInteraction(nextX);
    applyScaleRanges(plot, nextX, nextY);

    updateCursorOverlay(plot);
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

    const xScale = plot.scales.x;
    const yScale = plot.scales.y;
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
      trackCustomXRangeInteraction(nextX);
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

    applyScaleRanges(plot, nextX, nextY);
    updateCursorOverlay(plot);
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

  return () => {
    wrapper.removeEventListener('wheel', handleWheel);
    over.removeEventListener('mousedown', handleMouseDown);
    over.removeEventListener('mouseenter', handleMouseEnter);
    over.removeEventListener('mouseleave', handleMouseLeave);
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', stopPanning);
  };
}
