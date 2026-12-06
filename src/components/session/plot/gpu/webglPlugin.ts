import type uPlot from 'uplot';
import { appendAppLog } from '../../../../store/useAppLogStore';
import { getSeriesArrays } from '../data';
import { visiblePoints } from '../lineDetail';
import { visibleXyPoints } from '../xyDetail';
import { acquireWebglRenderer, type GpuLine, type RendererLease } from './WebglLineRenderer';

interface CachedLine {
  xs: number[];
  ys: (number | null)[];
  spanGaps: boolean;
  /** The view the drawn buffer was chosen for. */
  view: number[];
  /** The points selected for `view`, absent while every sample is drawn. */
  selected: GpuLine | null;
  /** Every sample of `xs`/`ys`, kept for any later view that selects every sample. */
  all: GpuLine | null;
  drawn: GpuLine;
}

const sameView = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * uPlot keeps axes, cursor and gestures; only the series paths use WebGL. Each series
 * uploads the points selected for the current view: `visiblePoints` for time-ordered X,
 * which depends only on the X range and width, so Y-only changes such as Fixed Y panning
 * redraw the same buffer; `visibleXyPoints` for custom X, which also depends on Y. When
 * a custom-X view selects every sample, the series keeps that buffer, even while later
 * views select fewer points, so zooming back does not pack every sample again.
 */
export function webglPlugin(orderedX: boolean): uPlot.Plugin {
  let lease: RendererLease | null = null;
  let chart: uPlot | null = null;
  const cache = new Map<uPlot.Series, CachedLine>();
  const wrapped = new WeakSet<uPlot.Series>();

  const deleteLines = (entry: CachedLine) => {
    if (entry.selected) lease?.renderer.deleteLine(entry.selected);
    if (entry.all) lease?.renderer.deleteLine(entry.all);
  };
  const release = () => {
    cache.forEach(deleteLines);
    cache.clear();
    lease?.release();
    lease = null;
  };
  const fallback = (error?: unknown) => {
    release();
    if (error) appendAppLog({ level: 'warn', scope: 'plot', message: `Chart switched to Canvas: ${String(error)}` });
    const current = chart;
    queueMicrotask(() => { if (current && chart === current) current.redraw(true, false); });
  };
  const wrapPath = (plot: uPlot, index: number) => {
    const series = plot.series[index];
    if (!index || !lease || wrapped.has(series)) return;
    const nativePath = series.paths!;
    series.paths = (...args) => lease ? null : nativePath(...args);
    wrapped.add(series);
  };
  const prune = (plot: uPlot) => {
    const retained = new Set(plot.series);
    cache.forEach((entry, series) => {
      if (!retained.has(series)) {
        deleteLines(entry);
        cache.delete(series);
      }
    });
  };

  return { hooks: {
    init: plot => {
      chart = plot;
      lease = acquireWebglRenderer(() => fallback());
      plot.series.forEach((_series, index) => wrapPath(plot, index));
    },
    addSeries: wrapPath,
    delSeries: prune,
    draw: plot => {
      if (!lease) return;
      prune(plot);
      const { min: xMin, max: xMax } = plot.scales.x;
      const { min: yMin, max: yMax } = plot.scales.y;
      const width = Math.round(plot.bbox.width);
      const height = Math.round(plot.bbox.height);
      if (xMin == null || xMax == null || yMin == null || yMax == null || width < 1 || height < 1) return;
      const renderer = lease.renderer;
      try {
        renderer.begin(width, height);
        // Upload changed buffers together before issuing any curve draw calls.
        const lines = plot.series.flatMap((series, index) => {
          if (!index || !series.show) return [];
          const [xs, ys] = getSeriesArrays(plot.data, index);
          const spanGaps = Boolean(series.spanGaps);
          const view = orderedX ? [xMin, xMax, width] : [xMin, xMax, yMin, yMax, width, height];
          const previous = cache.get(series);
          const sameSource = previous !== undefined && previous.xs === xs && previous.ys === ys && previous.spanGaps === spanGaps;
          if (sameSource && sameView(previous.view, view)) return [{ series, index, line: previous.drawn }];
          const order = orderedX
            ? visiblePoints(xs, ys, xMin, xMax, width, spanGaps)
            : visibleXyPoints(xs, ys, { xMin, xMax, yMin, yMax, width, height }, spanGaps);
          let selected = previous?.selected ?? null;
          let all = previous?.all ?? null;
          if (order) {
            selected = renderer.upload(xs, ys, spanGaps, selected ?? undefined, order);
            // Samples that changed are packed again only when a view draws all of them.
            if (all && !sameSource) {
              renderer.deleteLine(all);
              all = null;
            }
          } else {
            // Selections are rebuilt for every view anyway; free the memory while it is unused.
            if (selected) renderer.deleteLine(selected);
            selected = null;
            if (!all || !sameSource) all = renderer.upload(xs, ys, spanGaps, all ?? undefined);
          }
          const drawn = (order ? selected : all)!;
          cache.set(series, { xs, ys, spanGaps, view, selected, all, drawn });
          return [{ series, index, line: drawn }];
        });
        lines.forEach(({ series, index, line }) => {
          const stroke = typeof series.stroke === 'function' ? series.stroke(plot, index) : series.stroke;
          if (typeof stroke !== 'string') throw new Error('Curve stroke requires Canvas.');
          const pixelRatio = plot.ctx.canvas.width / plot.width;
          renderer.draw(line, { min: xMin, max: xMax }, { min: yMin, max: yMax },
            stroke, (series.width ?? 1.6) * pixelRatio, series.alpha ?? 1);
        });
        renderer.composite(plot.ctx, plot.bbox.left, plot.bbox.top);
      } catch (error) { fallback(error); }
    },
    destroy: () => { chart = null; release(); },
  } };
}
