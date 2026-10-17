import uPlot from 'uplot';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, PlotChartConfig } from '../../../models/plot';
import { buildIndexedTimeData } from '../indexedPlotData';
import { MIN_VALUE_X_SPAN, PLOT_FRAME_INTERVAL_MS } from './constants';
import { readCursor } from './cursor';
import { buildAlignedData, emptyPlotData, getPrimaryXs, remapPlotData } from './data';
import { computeTooltipWidths } from './format';
import { IndexedPlotSource, type IndexedQueryState } from './IndexedPlotSource';
import { installPlotInteractions, type PlotInteractions } from './interactions';
import { createPlotOptions } from './options';
import { PlotViewport } from './PlotViewport';
import { fieldKeys, isFaceted, isIndexed, type PlotInput, type PlotRuntime } from './runtime';
import { sampleTimeRange } from './sampleWindow';
import { createPlotSeriesOptions, readPlotTheme } from './theme';
import type { CursorInfo, TooltipWidths } from './types';
import { computeFullWindow, configurePlotDrag, viewStatesEqual } from './view';

interface Callbacks {
  cursor: (cursor: CursorInfo | null) => void;
  indexed: (state: IndexedQueryState) => void;
  config: (config: PlotChartConfig) => void;
}

/** One chart lifetime. React supplies input; this class owns every browser resource. */
export class PlotController {
  private runtime: PlotRuntime;
  private callbacks: Callbacks;
  private viewport: PlotViewport;
  private indexed: IndexedPlotSource;
  private indexedState: IndexedQueryState = { response: null, loading: false, error: null };
  private fullIndexedRange: PlotAxisRange | null = null;
  private capturedSamples: ChannelSampleMap;
  private widths: TooltipWidths = { time: 3, valuesByKey: new Map() };
  private pointerInside = false;
  private frame: number | null = null;
  private lastFrame = 0;
  private interactions: PlotInteractions | undefined;
  private observer: ResizeObserver;

  constructor(wrapper: HTMLDivElement, host: HTMLDivElement, input: PlotInput, callbacks: Callbacks) {
    this.runtime = { wrapper, host, input, plot: null, data: null, theme: readPlotTheme() };
    this.callbacks = callbacks;
    this.capturedSamples = this.selectedSamples(input);
    this.viewport = new PlotViewport(this.runtime, () => this.sourceXs(), range => {
      if (isIndexed(this.runtime.input)) this.queryIndexed(range, false);
      else if (!this.runtime.input.config.xAxisChannelKey) this.ensureTimeData(range);
    });
    this.indexed = new IndexedPlotSource(state => {
      this.indexedState = state;
      this.callbacks.indexed(state);
    });
    this.observer = new ResizeObserver(() => this.resize(this.runtime.plot?.height ?? this.runtime.input.config.height));
    this.observer.observe(wrapper);
    this.create();
  }

  private retainedData(range?: PlotAxisRange): uPlot.AlignedData {
    const { input } = this.runtime;
    return buildAlignedData(this.capturedSamples, fieldKeys(input), input.config.xAxisChannelKey,
      input.sessionStartedAtMs, input.timelineMode, range)
      ?? emptyPlotData(input.fields.length, isFaceted(input));
  }

  private selectedSamples(input: PlotInput): ChannelSampleMap {
    return Object.fromEntries([...fieldKeys(input), input.config.xAxisChannelKey]
      .filter(key => input.sampleMap[key]).map(key => [key, input.sampleMap[key]]));
  }

  private ensureTimeData(range: PlotAxisRange): void {
    const xs = this.runtime.data?.[0] as number[] | undefined;
    const bounds = this.timeBounds();
    if (xs?.length && bounds.length) {
      const min = Math.max(range.min, bounds[0]);
      const max = Math.min(range.max, bounds[1]);
      // A loaded log often already covers the new viewport. Reusing its arrays
      // avoids merging the same source samples on every wheel/mouse event.
      if (xs[0] <= min && xs[xs.length - 1] >= max) return;
    }
    this.setData(this.retainedData(range));
  }

  private timeBounds(): number[] {
    const { input } = this.runtime;
    const range = sampleTimeRange(this.capturedSamples, fieldKeys(input),
      input.sessionStartedAtMs, input.timelineMode);
    return range ? [range.min, range.max] : [];
  }

  private sourceXs(): number[] {
    if (isIndexed(this.runtime.input)) return this.fullIndexedRange ? [this.fullIndexedRange.min, this.fullIndexedRange.max] : [];
    // Custom-X plots already contain the full snapshot; time plots only render a window.
    if (this.runtime.input.config.xAxisChannelKey) return this.runtime.data ? getPrimaryXs(this.runtime.data, true) : [];
    return this.timeBounds();
  }

  private setData(data: uPlot.AlignedData): void {
    this.runtime.data = data;
    this.runtime.plot?.setData(data, false);
    this.measureTooltip();
  }

  private measureTooltip(): void {
    const { input, data } = this.runtime;
    if (data) this.widths = computeTooltipWidths(data, input.fields, input.config.decimalPlaces, isFaceted(input));
  }

  private create(): void {
    const { input, host, wrapper } = this.runtime;
    if (!input.fields.length) return;
    const data = emptyPlotData(input.fields.length, isFaceted(input));
    const plot = new uPlot(createPlotOptions(this.runtime, this.viewport, this.refreshCursor), data, host);
    this.runtime.plot = plot;
    this.runtime.data = data;
    configurePlotDrag(plot, input.config.dragMode);
    this.interactions = installPlotInteractions(plot, wrapper, {
      state: () => ({
        customX: this.runtime.input.config.xAxisChannelKey,
        paused: this.runtime.input.config.paused,
        yMode: this.runtime.input.config.yMode,
        dragMode: this.runtime.input.config.dragMode,
      }),
      trackXRangeInteraction: this.viewport.trackInteraction,
      followXWindow: this.viewport.followLiveWindow,
      onPointerInside: inside => {
        this.pointerInside = inside;
        if (!inside) this.callbacks.cursor(null);
      },
      applyScaleRanges: this.viewport.apply,
      updateCursorOverlay: this.refreshCursor,
    });
    if (isIndexed(input)) this.queryIndexed(this.viewport.x, this.viewport.x === null);
    else this.refresh(true, !input.config.paused);
    this.applyVisibility();
  }

  private queryIndexed(range: PlotAxisRange | null, reset: boolean, resetFixedY = false): void {
    const { input, plot } = this.runtime;
    if (!plot || !isIndexed(input)) return;
    const full = this.fullIndexedRange;
    const requested = range && full ? { min: Math.max(range.min, full.min), max: Math.min(range.max, full.max) } : range;
    if (requested && requested.min > requested.max) {
      this.indexed.cancel();
      this.setData(emptyPlotData(input.fields.length, true));
      this.callbacks.indexed({ ...this.indexedState, loading: false });
      return;
    }
    this.indexed.query(input.sessionId, fieldKeys(input), plot.width, requested, (response, latest) => {
      // Query invalidation also runs on source changes and teardown.
      const current = this.runtime.input;
      const data = buildIndexedTimeData(response, fieldKeys(current));
      const previousData = this.runtime.data;
      const unchanged = previousData?.length === data.length && data.every((series, index) => series === previousData[index]);
      if (!unchanged) this.setData(data);
      this.fullIndexedRange = computeFullWindow([response.fullStartTimeUs / 1e6, response.fullEndTimeUs / 1e6]);
      // A cache hit during a gesture already has the data; apply() commits its axes.
      if (unchanged && !reset && !resetFixedY) return;
      // A completed read may trail an ongoing drag. Display its data without
      // pulling the axes back to the viewport that originally requested it.
      const x = reset && latest ? this.fullIndexedRange : this.viewport.x ?? range ?? this.fullIndexedRange;
      const y = current.config.yMode === 'auto' || resetFixedY ? this.viewport.autoY(x) : this.viewport.y ?? current.config.fixedYRange;
      this.viewport.commit(x, y);
      if (resetFixedY && current.config.yMode === 'fixed') this.callbacks.config({ ...current.config, fixedYRange: y });
      this.refreshCursor();
    });
  }

  private refresh(preserveView = false, capture = true): void {
    const { input, plot } = this.runtime;
    if (!plot) return;
    if (capture) this.capturedSamples = this.selectedSamples(input);
    const customX = Boolean(input.config.xAxisChannelKey);
    const xyData = customX ? this.retainedData() : null;
    const xs = xyData ? getPrimaryXs(xyData, true) : this.timeBounds();
    const x = this.viewport.windowFor(xs, preserveView);
    this.setData(xyData ?? this.retainedData(x));
    const y = input.config.yMode === 'auto' ? this.viewport.autoY(x) : this.viewport.y ?? input.config.fixedYRange ?? { min: -1, max: 1 };
    this.viewport.commit(x, y);
    this.refreshCursor();
  }

  private scheduleRefresh(): void {
    if (this.frame !== null) return;
    const render = (time: number) => {
      if (time - this.lastFrame < PLOT_FRAME_INTERVAL_MS - 0.5) {
        this.frame = requestAnimationFrame(render);
        return;
      }
      this.frame = null;
      this.lastFrame = time;
      this.refresh();
    };
    this.frame = requestAnimationFrame(render);
  }

  private cancelFrame(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  private applyVisibility(): void {
    const { input, plot } = this.runtime;
    if (!plot) return;
    const { x, y } = this.viewport.snapshot;
    plot.batch(() => {
      input.fields.forEach((field, index) => plot.setSeries(index + 1,
        { show: !input.config.hiddenChannelKeys.includes(field.channelKey) }, false));
      // uPlot clears faceted scales when visibility changes.
      if (x) plot.setScale('x', x);
      if (y) plot.setScale('y', y);
    });
    this.refreshCursor();
  }

  private syncSeries(previous: PlotInput): void {
    const { plot, input, data, theme } = this.runtime;
    if (!plot || !data) return;
    const oldKeys = fieldKeys(previous);
    const keys = fieldKeys(input);
    const added = keys.some(key => !oldKeys.includes(key));
    if (added) this.capturedSamples = this.selectedSamples(input);
    const nextData = added && !isIndexed(input)
      ? this.retainedData(this.viewport.x ?? undefined)
      : remapPlotData(data, oldKeys, keys, isFaceted(input));
    const working = [...oldKeys];
    plot.batch(() => {
      for (let index = working.length - 1; index >= 0; index--) {
        if (!keys.includes(working[index])) {
          plot.delSeries(index + 1);
          working.splice(index, 1);
        }
      }
      keys.forEach((key, index) => {
        const current = working.indexOf(key);
        if (current === index && oldKeys.indexOf(key) === index) return;
        if (current >= 0) {
          plot.delSeries(current + 1);
          working.splice(current, 1);
        }
        plot.addSeries(createPlotSeriesOptions(input.fields[index], index, theme, isFaceted(input), isIndexed(input)), index + 1);
        working.splice(index, 0, key);
      });
      this.setData(nextData);
    });
    this.applyVisibility();
    if (input.config.yMode === 'auto') this.viewport.commit(null, this.viewport.autoY());
    if (isIndexed(input) && !this.indexed.hasKeys(keys)) this.queryIndexed(this.viewport.x, this.fullIndexedRange === null);
  }

  update(input: PlotInput): void {
    const previous = this.runtime.input;
    if ((Object.keys(input) as (keyof PlotInput)[]).every(key => input[key] === previous[key])) return;
    this.runtime.input = input;
    const config = input.config;
    const viewChanged = !viewStatesEqual(previous.config.viewState, config.viewState);
    if (viewChanged || previous.config.paused !== config.paused || previous.config.dragMode !== config.dragMode
      || previous.config.yMode !== config.yMode) this.interactions?.cancelPending();
    if (viewChanged) {
      this.viewport.x = config.viewState.x;
      this.viewport.y = config.viewState.y;
      this.viewport.manuallyAdjusted = config.viewState.xManuallyAdjusted;
    }
    const sourceChanged = previous.sessionId !== input.sessionId || isIndexed(previous) !== isIndexed(input)
      || previous.config.xAxisChannelKey !== config.xAxisChannelKey
      || previous.sessionStartedAtMs !== input.sessionStartedAtMs || previous.timelineMode !== input.timelineMode;
    if (sourceChanged) {
      this.destroyPlot();
      this.viewport.reset();
      this.indexed.cancel(true);
      this.fullIndexedRange = null;
      this.indexedState = { response: null, loading: false, error: null };
      this.callbacks.indexed(this.indexedState);
      this.capturedSamples = this.selectedSamples(input);
      this.create();
      return;
    }
    if (Boolean(previous.fields.length) !== Boolean(input.fields.length)) {
      this.destroyPlot();
      this.capturedSamples = this.selectedSamples(input);
      if (!input.fields.length) {
        this.indexed.cancel(true);
        this.fullIndexedRange = null;
        this.indexedState = { response: null, loading: false, error: null };
        this.callbacks.indexed(this.indexedState);
      }
      this.create();
      return;
    }
    const plot = this.runtime.plot;
    if (!plot) return;
    const keys = fieldKeys(input);
    const keysChanged = keys.join('\0') !== fieldKeys(previous).join('\0');
    if (keysChanged) this.interactions?.cancelPending();
    if (keysChanged) this.syncSeries(previous);
    if (previous.config.paused !== config.paused) {
      this.cancelFrame();
      if (!config.paused && config.xAxisChannelKey && this.viewport.x) {
        this.viewport.manuallyAdjusted = false;
        this.viewport.followSpan = this.viewport.x.max - this.viewport.x.min;
      }
    }
    if (previous.config.dragMode !== config.dragMode) configurePlotDrag(plot, config.dragMode);
    if (previous.config.height !== config.height) this.resize(config.height);
    if (previous.config.yMode !== config.yMode || previous.config.fixedYRange !== config.fixedYRange) {
      this.viewport.commit(null, config.yMode === 'auto' ? this.viewport.autoY() : config.fixedYRange ?? this.viewport.y);
    }
    if (previous.config.hiddenChannelKeys !== config.hiddenChannelKeys) this.applyVisibility();
    if (previous.fields !== input.fields || previous.config.decimalPlaces !== config.decimalPlaces) {
      input.fields.forEach((field, index) => { plot.series[index + 1].label = field.displayName; });
      this.measureTooltip();
      plot.redraw(true, true);
    }
    const cleared = input.clearEpoch !== previous.clearEpoch;
    if (cleared) this.resetZoom();
    else if (viewChanged && !isIndexed(input)) this.refresh(true);
    else if (!isIndexed(input) && (!config.paused || (!this.viewport.manuallyAdjusted
      && (config.xAxisChannelKey || input.timelineMode === 'source-relative')))) {
      const samplesChanged = [...keys, config.xAxisChannelKey].some(key => input.sampleMap[key] !== previous.sampleMap[key]);
      if (samplesChanged || keysChanged || previous.config.paused !== config.paused) {
        if (config.paused && input.timelineMode === 'source-relative' && !this.viewport.manuallyAdjusted) this.viewport.x = null;
        this.scheduleRefresh();
      }
    }
    this.refreshCursor();
  }

  refreshCursor = (): void => {
    const plot = this.runtime.plot;
    if (this.pointerInside && plot) this.callbacks.cursor(readCursor(plot, this.runtime, this.widths));
  };

  resetZoom = (): void => {
    this.interactions?.cancelPending();
    this.cancelFrame();
    this.viewport.reset();
    if (isIndexed(this.runtime.input)) {
      this.indexed.cancel();
      this.queryIndexed(null, true, true);
    } else {
      this.capturedSamples = this.selectedSamples(this.runtime.input);
      const customX = this.runtime.input.config.xAxisChannelKey;
      const xs = customX ? getPrimaryXs(this.retainedData(), true) : this.timeBounds();
      this.viewport.x = computeFullWindow(xs, customX ? MIN_VALUE_X_SPAN : undefined);
      this.refresh(true);
      const y = this.viewport.autoY();
      this.viewport.commit(null, y);
      if (this.runtime.input.config.yMode === 'fixed') this.callbacks.config({ ...this.runtime.input.config, fixedYRange: y });
    }
    this.refreshCursor();
  };

  toggleYMode = (): void => {
    const config = this.runtime.input.config;
    this.callbacks.config({
      ...config, yMode: config.yMode === 'auto' ? 'fixed' : 'auto',
      fixedYRange: config.yMode === 'auto' ? this.viewport.y ?? { min: -1, max: 1 } : null
    });
  };

  resize(height = this.runtime.input.config.height): void {
    const { plot, wrapper } = this.runtime;
    if (!plot) return;
    const width = Math.max(360, Math.floor(wrapper.getBoundingClientRect().width - 2));
    const changed = width !== plot.width;
    if (changed || height !== plot.height) plot.setSize({ width, height });
    if (changed && isIndexed(this.runtime.input) && this.viewport.x) this.queryIndexed(this.viewport.x, false);
    this.refreshCursor();
  }

  changeTheme = (): void => {
    this.runtime.theme = readPlotTheme();
    this.destroyPlot();
    this.create();
  };

  private destroyPlot(): void {
    this.cancelFrame();
    this.indexed.cancel();
    this.interactions?.dispose();
    this.interactions = undefined;
    this.runtime.plot?.destroy();
    this.runtime.plot = null;
    this.runtime.data = null;
    this.pointerInside = false;
    this.callbacks.cursor(null);
  }

  dispose(): void {
    const config = this.runtime.input.config;
    const viewState = this.viewport.snapshot;
    if (!viewStatesEqual(config.viewState, viewState)) this.callbacks.config({ ...config, viewState });
    this.observer.disconnect();
    this.destroyPlot();
  }
}
