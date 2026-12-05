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
  /** The view the selected points depend on. */
  view: number[];
  /** Every sample is packed, which is valid for any view that also selects every sample. */
  all: boolean;
  line: GpuLine;
}

const sameView = (a: number[], b: number[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * uPlot keeps axes, cursor and gestures; only the series paths use WebGL. Each series
 * uploads the points selected for the current view: `visiblePoints` for time-ordered X,
 * which depends only on the X range and width, so Y-only changes such as Fixed Y panning
 * redraw the same buffer; `visibleXyPoints` for custom X, which also depends on Y. When
 * a custom-X view selects every sample, a buffer already holding every sample is kept.
 */
export function webglPlugin(orderedX: boolean): uPlot.Plugin {
  let lease: RendererLease | null = null;
  let chart: uPlot | null = null;
  const cache = new Map<uPlot.Series, CachedLine>();
  const wrapped = new WeakSet<uPlot.Series>();

  const release = () => {
    cache.forEach(entry => lease?.renderer.deleteLine(entry.line));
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
        lease?.renderer.deleteLine(entry.line);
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
          if (sameSource && sameView(previous.view, view)) return [{ series, index, cached: previous }];
          const order = orderedX
            ? visiblePoints(xs, ys, xMin, xMax, width, spanGaps)
            : visibleXyPoints(xs, ys, { xMin, xMax, yMin, yMax, width, height }, spanGaps);
          const line = sameSource && previous.all && !order
            ? previous.line
            : renderer.upload(xs, ys, spanGaps, previous?.line, order ?? undefined);
          const cached: CachedLine = { xs, ys, spanGaps, view, all: !order, line };
          cache.set(series, cached);
          return [{ series, index, cached }];
        });
        lines.forEach(({ series, index, cached }) => {
          const stroke = typeof series.stroke === 'function' ? series.stroke(plot, index) : series.stroke;
          if (typeof stroke !== 'string') throw new Error('Curve stroke requires Canvas.');
          const pixelRatio = plot.ctx.canvas.width / plot.width;
          renderer.draw(cached.line, { min: xMin, max: xMax }, { min: yMin, max: yMax },
            stroke, (series.width ?? 1.6) * pixelRatio, series.alpha ?? 1);
        });
        renderer.composite(plot.ctx, plot.bbox.left, plot.bbox.top);
      } catch (error) { fallback(error); }
    },
    destroy: () => { chart = null; release(); },
  } };
}
