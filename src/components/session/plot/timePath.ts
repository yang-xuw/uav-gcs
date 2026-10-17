import uPlot from 'uplot';

function bound(xs: number[], value: number, upper: boolean): number {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (xs[mid] < value || (upper && xs[mid] === value)) low = mid + 1;
    else high = mid;
  }
  return low;
}

let linear: uPlot.Series.PathBuilder | undefined;

/** uPlot mode 2 passes every point; clip sorted time series before building paths. */
export const timePath: uPlot.Series.PathBuilder = (plot, seriesIndex) => {
  const [xs] = plot.data[seriesIndex] as unknown as [number[], number[]];
  const { min, max } = plot.scales.x;
  if (!xs.length || min == null || max == null || max < xs[0] || min > xs[xs.length - 1]) return null;
  const first = Math.max(0, bound(xs, min, false) - 1);
  const last = Math.min(xs.length - 1, bound(xs, max, true));
  // Keep adjacent points so segments crossing the viewport edges stay continuous.
  linear ??= uPlot.paths.linear!();
  return linear(plot, seriesIndex, first, last);
};
