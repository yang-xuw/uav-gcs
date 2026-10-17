import type uPlot from 'uplot';
import { appendAppLog } from '../../../../store/useAppLogStore';
import { getSeriesArrays } from '../data';
import { visibleLineRuns } from './lineGeometry';
import { acquireWebglRenderer, type GpuLine, type RendererLease } from './WebglLineRenderer';

interface CachedLine {
  xs: number[];
  ys: (number | null)[];
  spanGaps: boolean;
  line: GpuLine;
}

/** uPlot keeps axes, cursor and gestures; only the series paths use WebGL. */
export function webglPlugin(faceted: boolean, orderedX: boolean): uPlot.Plugin {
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
          const [xs, ys] = getSeriesArrays(plot.data, index, faceted);
          const spanGaps = Boolean(series.spanGaps);
          let cached = cache.get(series);
          if (!cached || cached.xs !== xs || cached.ys !== ys || cached.spanGaps !== spanGaps) {
            const line = renderer.upload(xs, ys, spanGaps, cached?.line);
            cached = { xs, ys, spanGaps, line };
            cache.set(series, cached);
          }
          return [{ series, index, cached }];
        });
        lines.forEach(({ series, index, cached }) => {
          const xs = cached.xs;
          const runs = visibleLineRuns(cached.line, xs, xMin, xMax, orderedX);
          const stroke = typeof series.stroke === 'function' ? series.stroke(plot, index) : series.stroke;
          if (typeof stroke !== 'string') throw new Error('Curve stroke requires Canvas.');
          const pixelRatio = plot.ctx.canvas.width / plot.width;
          renderer.draw(cached.line, runs, { min: xMin, max: xMax }, { min: yMin, max: yMax },
            stroke, (series.width ?? 1.6) * pixelRatio, series.alpha ?? 1);
        });
        renderer.composite(plot.ctx, plot.bbox.left, plot.bbox.top);
      } catch (error) { fallback(error); }
    },
    destroy: () => { chart = null; release(); },
  } };
}
