import { computeYRange } from '@src/components/session/plot/data';
import { nearestXyPoint, visibleXyPoints, xyRangeExtent, type XyView } from '@src/components/session/plot/xyDetail';
import type uPlot from 'uplot';
import { describe, expect, it } from 'vitest';

/** Deterministic noise, so failures reproduce. */
function noise(count: number, seed = 1): number[] {
  let state = seed;
  return Array.from({ length: count }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  });
}

const drawable = (x: number, y: number | null) => y !== null && Number.isFinite(x) && Number.isFinite(y);

/** Pixels the drawn segments pass through, sampled every quarter pixel and clipped to the view. */
function rasterize(xs: number[], ys: (number | null)[], order: number[], view: XyView, spanGaps: boolean): Set<number> {
  const cells = new Set<number>();
  let previous: [number, number] | null = null;
  for (const index of order) {
    const x = xs[index];
    const y = ys[index];
    if (y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
      if (!spanGaps || Number.isNaN(y)) previous = null;
      continue;
    }
    const point: [number, number] = [
      (x - view.xMin) / (view.xMax - view.xMin) * view.width,
      (y - view.yMin) / (view.yMax - view.yMin) * view.height,
    ];
    if (previous) {
      // Clip the segment to the view (Liang-Barsky) before sampling it.
      let [t0, t1] = [0, 1];
      const [dx, dy] = [point[0] - previous[0], point[1] - previous[1]];
      for (const [p, q] of [[-dx, previous[0]], [dx, view.width - previous[0]], [-dy, previous[1]], [dy, view.height - previous[1]]]) {
        if (p === 0) { if (q < 0) t0 = 2; continue; }
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      }
      const steps = Math.ceil(Math.hypot(dx, dy) * (t1 - t0) * 4) + 1;
      for (let step = 0; t0 <= t1 && step <= steps; step++) {
        const t = t0 + (t1 - t0) * step / steps;
        const cx = Math.min(view.width - 1, Math.floor(previous[0] + dx * t));
        const cy = Math.min(view.height - 1, Math.floor(previous[1] + dy * t));
        cells.add(cx * 100_000 + cy);
      }
    }
    previous = point;
  }
  return cells;
}

/** The selected indices, which must be a reduction rather than every sample. */
function select(xs: number[], ys: (number | null)[], view: XyView, spanGaps: boolean): number[] {
  const order = visibleXyPoints(xs, ys, view, spanGaps);
  expect(order).not.toBeNull();
  return Array.from(order!);
}

/** Every pixel of one drawing lies within one pixel of the other drawing, both ways. */
function expectSamePixels(xs: number[], ys: (number | null)[], view: XyView, spanGaps: boolean, order: number[]) {
  const all = rasterize(xs, ys, xs.map((_, index) => index), view, spanGaps);
  const drawn = rasterize(xs, ys, order, view, spanGaps);
  const near = (cells: Set<number>, cell: number) => {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (cells.has(cell + dx * 100_000 + dy)) return true;
    return false;
  };
  expect(all.size).toBeGreaterThan(0);
  expect([...all].filter(cell => !near(drawn, cell))).toEqual([]);
  expect([...drawn].filter(cell => !near(all, cell))).toEqual([]);
}

function trajectory(count: number) {
  const offsets = noise(count * 2, 5);
  const xs = Array.from({ length: count }, (_, index) => Math.cos(index / 3000) * (1 + index / count) + offsets[index] * 0.002);
  const ys: (number | null)[] = Array.from({ length: count }, (_, index) => Math.sin(index / 1700) + offsets[count + index] * 0.002);
  return { xs, ys };
}

describe('visible XY points', () => {
  it('draws every sample of a series with few samples per pixel or an invalid view', () => {
    const xs = [3, 1, 2, 5];
    expect(visibleXyPoints(xs, [1, 2, 3, 4], { xMin: 0, xMax: 6, yMin: 0, yMax: 5, width: 300, height: 100 }, true)).toBeNull();
    const { xs: dense, ys } = trajectory(10_000);
    expect(visibleXyPoints(dense, ys, { xMin: 1, xMax: 1, yMin: 0, yMax: 5, width: 300, height: 100 }, true)).toBeNull();
    expect(visibleXyPoints(dense, ys, { xMin: 0, xMax: 1, yMin: 0, yMax: Infinity, width: 300, height: 100 }, true)).toBeNull();
  });

  it('draws every sample when most of them would remain', () => {
    // Uniform noise: consecutive samples jump across the view, so nearly every segment is visible.
    const count = 200_000;
    const xs = noise(count, 41);
    const ys = noise(count, 43);
    expect(visibleXyPoints(xs, ys, { xMin: -0.1, xMax: 0.1, yMin: -0.5, yMax: 0.5, width: 300, height: 150 }, true)).toBeNull();
    // The same cloud far smaller than one pixel collapses to a few segments.
    const tiny = xs.map(x => x * 1e-6);
    expect(visibleXyPoints(tiny, ys.map(y => y * 1e-6), { xMin: -1, xMax: 1, yMin: -1, yMax: 1, width: 300, height: 150 }, true)!.length)
      .toBeLessThan(count / 100);
  });

  it('draws a dense trajectory with far fewer points and the same pixels', () => {
    const { xs, ys } = trajectory(60_000);
    const full: XyView = { xMin: -2.2, xMax: 2.2, yMin: -1.2, yMax: 1.2, width: 300, height: 150 };
    const order = select(xs, ys, full, true);
    expect(order.length).toBeLessThan(xs.length / 5);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expectSamePixels(xs, ys, full, true, order);
    // Zoomed in, samples outside the view collapse to their entry and exit segments.
    const zoomed: XyView = { xMin: 0.2, xMax: 0.6, yMin: 0.1, yMax: 0.4, width: 300, height: 150 };
    const inside = select(xs, ys, zoomed, true);
    expect(inside.length).toBeLessThan(xs.length / 5);
    expectSamePixels(xs, ys, zoomed, true, inside);
  });

  it('keeps the full width of a path whose noise spans a few pixels', () => {
    // Data units are pixels: about 20 samples per column, spread ±1.5 pixels across the path.
    const count = 6000;
    const jitter = noise(count * 2, 29);
    const xs = Array.from({ length: count }, (_, index) => index / 20 + jitter[index] * 0.5);
    const ys = Array.from({ length: count }, (_, index) => 75 + 20 * Math.sin(index / 500) + jitter[count + index] * 3);
    const view: XyView = { xMin: 0, xMax: 300, yMin: 0, yMax: 150, width: 300, height: 150 };
    expectSamePixels(xs, ys, view, true, select(xs, ys, view, true));
  });

  it('keeps the actual segments that enter and leave the view', () => {
    // Long excursions far outside the view, each followed by two samples inside it.
    const xs: number[] = [];
    const ys: number[] = [];
    const far = noise(40 * 300 * 2, 31);
    const near = noise(40 * 2 * 2, 37);
    for (let cycle = 0; cycle < 40; cycle++) {
      for (let step = 0; step < 300; step++) {
        const index = cycle * 300 + step;
        xs.push(75 + far[index * 2] * 50);
        ys.push(75 + far[index * 2 + 1] * 50);
      }
      for (let step = 0; step < 2; step++) {
        const index = cycle * 2 + step;
        xs.push(near[index * 2] * 1.8);
        ys.push(near[index * 2 + 1] * 1.8);
      }
    }
    const view: XyView = { xMin: -1, xMax: 1, yMin: -1, yMax: 1, width: 400, height: 400 };
    const order = select(xs, ys, view, true);
    expect(order.length).toBeLessThan(xs.length / 5);
    expectSamePixels(xs, ys, view, true, order);
  });

  it('merges noisy samples within a pixel and keeps the same pixels', () => {
    // Values held for ten samples, with sub-pixel jitter, jump across the view between holds.
    const count = 40_000;
    const a = noise(count / 10, 11);
    const b = noise(count / 10, 13);
    const jitter = noise(count, 23);
    const xs = Array.from({ length: count }, (_, index) => a[Math.floor(index / 10)] + jitter[index] * 1e-4);
    const ys = Array.from({ length: count }, (_, index) => b[Math.floor(index / 10)] - jitter[index] * 1e-4);
    const view: XyView = { xMin: -0.6, xMax: 0.6, yMin: -0.6, yMax: 0.6, width: 120, height: 60 };
    const order = select(xs, ys, view, true);
    expect(order.length).toBeLessThan(count / 3);
    expectSamePixels(xs, ys, view, true, order);
    // Zoomed into a narrow band, samples beyond one edge merge; segments crossing the band stay.
    const band: XyView = { xMin: -0.05, xMax: 0.05, yMin: -0.6, yMax: 0.6, width: 120, height: 60 };
    const crossing = select(xs, ys, band, true);
    expect(crossing.length).toBeLessThan(count / 3);
    expectSamePixels(xs, ys, band, true, crossing);
  });

  it('breaks exactly at gaps and spans other undrawable samples only when allowed', () => {
    const { xs, ys } = trajectory(30_000);
    ys[10_000] = NaN;
    ys[20_000] = null;
    xs[25_000] = NaN;
    const view: XyView = { xMin: -2.2, xMax: 2.2, yMin: -1.2, yMax: 1.2, width: 300, height: 150 };
    const spanned = select(xs, ys, view, true);
    expect(spanned).toContain(10_000);
    expect(spanned).not.toContain(20_000);
    expect(spanned).not.toContain(25_000);
    expectSamePixels(xs, ys, view, true, spanned);
    const split = select(xs, ys, view, false);
    expect(split).toEqual(expect.arrayContaining([10_000, 20_000, 25_000]));
    expectSamePixels(xs, ys, view, false, split);
  });
});

describe('X queries', () => {
  const count = 50_000;
  const xs = noise(count, 17).map(value => Math.round(value * 500) / 100);
  const ys: (number | null)[] = noise(count, 19);
  ys[123] = NaN;
  ys[456] = null;
  ys[789] = Infinity;
  xs[1011] = NaN;

  it('finds Y extents over an X range like a full scan', () => {
    for (const [min, max] of [[-10, 10], [-1, 1], [0.37, 0.37], [-2.5, -2.49], [2.4, 3], [5, 6], [-0.004, 0.004]]) {
      const inside = ys.filter((y, index) => drawable(xs[index], y) && xs[index] >= min && xs[index] <= max) as number[];
      const expected = inside.length ? { min: Math.min(...inside), max: Math.max(...inside) } : null;
      expect(xyRangeExtent(xs, ys, min, max)).toEqual(expected);
    }
    const data = [null, [xs, ys]] as unknown as uPlot.AlignedData;
    const visible = xyRangeExtent(xs, ys, -1, 1)!;
    const pad = (visible.max - visible.min) * 0.1;
    expect(computeYRange(data, ['v'], new Set(), -1, 1, false)).toEqual({ min: visible.min - pad, max: visible.max + pad });
  });

  it('finds the nearest sample by X, preferring the earliest of equal candidates', () => {
    const scan = (x: number) => {
      let nearest = -1;
      xs.forEach((value, index) => {
        if (drawable(value, ys[index]) && (nearest < 0 || Math.abs(value - x) < Math.abs(xs[nearest] - x))) nearest = index;
      });
      return nearest < 0 ? null : { x: xs[nearest], value: ys[nearest] };
    };
    for (const x of [0, 0.37, -2.495, 2.5, 7, -7, 1.234567, xs[0], xs[999]]) {
      expect(nearestXyPoint(xs, ys, x)).toEqual(scan(x));
    }
    expect(nearestXyPoint(xs, ys, NaN)).toBeNull();
    expect(nearestXyPoint([1, 2], [NaN, null], 1)).toBeNull();
  });
});
