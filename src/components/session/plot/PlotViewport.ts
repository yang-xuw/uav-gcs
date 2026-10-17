import type uPlot from 'uplot';
import type { PlotAxisRange, PlotViewState } from '../../../models/plot';
import {
  EMPTY_PLOT_VIEW_STATE,
  LIVE_WINDOW_S,
  MIN_VALUE_X_SPAN,
  MIN_X_SPAN_S,
  MIN_Y_SPAN,
} from './constants';
import { computeYRange } from './data';
import { fieldKeys, isFaceted, type PlotRuntime } from './runtime';
import { cloneRange, computeFollowWindow, computeFullWindow } from './view';

/** Axis state and gesture rules. Data loading is supplied by the controller. */
export class PlotViewport {
  x: PlotAxisRange | null;
  y: PlotAxisRange | null;
  manuallyAdjusted: boolean;
  followSpan: number | null = null;
  private runtime: PlotRuntime;
  private beforeXChange: (range: PlotAxisRange) => void;
  private sourceXs: () => number[];

  constructor(runtime: PlotRuntime, sourceXs: () => number[], beforeXChange: (range: PlotAxisRange) => void) {
    this.runtime = runtime;
    this.sourceXs = sourceXs;
    this.beforeXChange = beforeXChange;
    const initial = runtime.input.config.viewState ?? EMPTY_PLOT_VIEW_STATE;
    this.x = cloneRange(initial.x);
    this.y = cloneRange(initial.y);
    this.manuallyAdjusted = initial.xManuallyAdjusted;
  }

  get snapshot(): PlotViewState {
    return { x: cloneRange(this.x), y: cloneRange(this.y), xManuallyAdjusted: this.manuallyAdjusted };
  }

  reset(): void {
    this.x = null;
    this.manuallyAdjusted = false;
    this.followSpan = null;
  }

  autoY(range = this.x): PlotAxisRange {
    const { data, input } = this.runtime;
    if (!data || !range) return { min: -1, max: 1 };
    return computeYRange(data, fieldKeys(input), new Set(input.config.hiddenChannelKeys), range.min, range.max,
      isFaceted(input), !input.config.xAxisChannelKey);
  }

  commit(x: PlotAxisRange | null, y: PlotAxisRange | null): void {
    const plot = this.runtime.plot;
    if (!plot) return;
    plot.batch(() => {
      if (x) plot.setScale('x', x);
      if (y) plot.setScale('y', y);
    });
    if (x) this.x = { ...x };
    if (y) this.y = { ...y };
  }

  apply = (_plot: uPlot, x: PlotAxisRange | null, fixedY: PlotAxisRange | null = null): void => {
    if (x) this.beforeXChange(x);
    const y = x && this.runtime.input.config.yMode === 'auto' ? this.autoY(x) : fixedY;
    this.commit(x, y);
  };

  trackInteraction = (range: PlotAxisRange): void => {
    this.manuallyAdjusted = this.runtime.input.config.paused;
    if (this.runtime.input.config.xAxisChannelKey) this.followSpan = this.manuallyAdjusted ? null : range.max - range.min;
  };

  onScale = (plot: uPlot, key: string): void => {
    const scale = plot.scales[key];
    if (scale?.min == null || scale.max == null) return;
    if (key === 'x') this.x = { min: scale.min, max: scale.max };
    if (key === 'y') this.y = { min: scale.min, max: scale.max };
  };

  onSelect = (plot: uPlot): void => {
    const { config } = this.runtime.input;
    const { left, top, width, height } = plot.select;
    let x: PlotAxisRange | null = null;
    let y: PlotAxisRange | null = null;
    if (config.dragMode === 'zoom') {
      if (width > 0) {
        const a = plot.posToVal(left, 'x');
        const b = plot.posToVal(left + width, 'x');
        const minSpan = config.xAxisChannelKey ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;
        if (Math.abs(b - a) >= minSpan) {
          x = { min: Math.min(a, b), max: Math.max(a, b) };
          if (!config.paused) x = this.followLiveWindow(x.max - x.min);
          this.trackInteraction(x);
        }
      }
      if (config.yMode === 'fixed' && height > 0) {
        const a = plot.posToVal(top, 'y');
        const b = plot.posToVal(top + height, 'y');
        if (Math.abs(b - a) >= MIN_Y_SPAN) y = { min: Math.min(a, b), max: Math.max(a, b) };
      }
    }
    if (x || y) queueMicrotask(() => {
      if (this.runtime.plot === plot) this.apply(plot, x, y);
    });
    plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
  };

  followLiveWindow = (span: number): PlotAxisRange => this.followWindow(this.sourceXs(), span);

  followWindow(xs: number[], requestedSpan?: number): PlotAxisRange {
    const customX = Boolean(this.runtime.input.config.xAxisChannelKey);
    const span = requestedSpan ?? (customX ? this.followSpan ?? LIVE_WINDOW_S : this.x ? this.x.max - this.x.min : LIVE_WINDOW_S);
    return computeFollowWindow(xs, span, customX ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S);
  }

  windowFor(xs: number[], preserveView = false): PlotAxisRange {
    const { config } = this.runtime.input;
    if (preserveView && this.x) return this.x;
    if (!config.xAxisChannelKey) {
      return config.paused ? this.x ?? computeFullWindow(xs) : this.followWindow(xs);
    }
    if (config.paused && this.manuallyAdjusted && this.x) return this.x;
    if (!config.paused && this.followSpan !== null) return this.followWindow(xs);
    return computeFullWindow(xs, MIN_VALUE_X_SPAN);
  }
}
