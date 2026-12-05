import { DETAIL_SAMPLES_PER_COLUMN, rangeExtent, visiblePoints } from '@src/components/session/plot/lineDetail';
import { describe, expect, it } from 'vitest';

/** Deterministic noise, so failures reproduce. */
function noise(count: number, seed = 1): number[] {
  let state = seed;
  return Array.from({ length: count }, () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648 - 0.5;
  });
}

/** Reference: the drawable samples of each pixel column, from a full scan. */
function columns(xs: number[], ys: (number | null)[], min: number, max: number, width: number) {
  const result = new Map<number, number[]>();
  xs.forEach((x, index) => {
    const y = ys[index];
    if (x < min || x > max || y === null || !Number.isFinite(y)) return;
    const column = Math.min(width - 1, Math.floor((x - min) / (max - min) * width));
    result.set(column, [...result.get(column) ?? [], index]);
  });
  return result;
}

describe('visible points', () => {
  it('returns every visible index and one neighbour per side for a sparse view', () => {
    const xs = Array.from({ length: 100 }, (_, index) => index);
    const ys = xs.map(x => x % 7);
    expect(visiblePoints(xs, ys, 10.5, 20.5, 400, true)).toEqual(Array.from({ length: 12 }, (_, index) => 10 + index));
    expect(visiblePoints(xs, ys, -5, 1, 400, true)).toEqual([0, 1, 2]);
    expect(visiblePoints(xs, ys, 200, 300, 400, true)).toEqual([99]);
    expect(visiblePoints([], [], 0, 1, 400, true)).toEqual([]);
  });

  it('keeps each dense column\'s first, extremes and last sample, in source order', () => {
    const count = 250_000;
    const xs = Array.from({ length: count }, (_, index) => index * 0.0025);
    const ys = noise(count).map((value, index) => value + Math.sin(index / 5000));
    ys[77_777] = 40;
    ys[150_001] = -40;
    const width = 300;
    // Bounds between samples, so the expected neighbours do not depend on rounding.
    const [min, max] = [10.001, 600.001];
    const points = visiblePoints(xs, ys, min, max, width, true);
    expect(points.length).toBeLessThanOrEqual(DETAIL_SAMPLES_PER_COLUMN * width + 2);
    expect(points).toEqual([...points].sort((a, b) => a - b));
    expect(points).toContain(77_777);
    expect(points).toContain(150_001);
    // The neighbours outside the view connect the curve to the axis edges.
    expect(points[0]).toBe(4000);
    expect(points.at(-1)).toBe(240_001);
    const drawn = new Set(points);
    for (const indices of columns(xs, ys, min, max, width).values()) {
      const values = indices.map(index => ys[index]);
      const extremes = [indices[0], indices.at(-1)!,
        indices[values.indexOf(Math.min(...values))], indices[values.indexOf(Math.max(...values))]];
      extremes.forEach(index => expect(drawn.has(index)).toBe(true));
      expect(indices.filter(index => drawn.has(index)).length).toBeLessThanOrEqual(4);
    }
  });

  it('breaks dense columns exactly at gaps and spans null only when gaps are spanned', () => {
    const count = 40_000;
    const xs = Array.from({ length: count }, (_, index) => index);
    const ys: (number | null)[] = noise(count, 7);
    ys[1000] = NaN;
    ys[1001] = NaN;
    ys[20_000] = null;
    ys[30_000] = Infinity;
    const spanned = visiblePoints(xs, ys, 0, count - 1, 100, true);
    expect(spanned).toEqual(expect.arrayContaining([1000, 1001]));
    expect(spanned).not.toContain(20_000);
    expect(spanned).not.toContain(30_000);
    // Each side of a gap still ends and starts at its actual neighbouring samples.
    expect(spanned).toEqual(expect.arrayContaining([999, 1002]));
    const split = visiblePoints(xs, ys, 0, count - 1, 100, false);
    expect(split).toEqual(expect.arrayContaining([1000, 1001, 19_999, 20_000, 20_001, 29_999, 30_000, 30_001]));
  });

  it('skips columns whose samples cannot be drawn', () => {
    const xs = Array.from({ length: 10_000 }, (_, index) => index);
    const ys: (number | null)[] = xs.map(x => (x < 5000 ? null : x));
    const points = visiblePoints(xs, ys, 0, 9999, 100, true);
    expect(points.filter(index => index < 5000)).toEqual([]);
    expect(points).toEqual(expect.arrayContaining([5000, 9999]));
  });
});

describe('range extents', () => {
  it('matches a full scan across block boundaries and ignores undrawable values', () => {
    const values: (number | null)[] = noise(70_000, 3);
    values[12_345] = 7;
    values[54_321] = -7;
    values[100] = NaN;
    values[101] = null;
    values[102] = Infinity;
    for (const [first, last] of [[0, 70_000], [12_346, 54_321], [12_345, 12_346], [5, 4100], [513, 66_003], [100, 103]]) {
      const finite = values.slice(first, last).filter((value): value is number => value !== null && Number.isFinite(value));
      const expected = finite.length ? { min: Math.min(...finite), max: Math.max(...finite) } : null;
      expect(rangeExtent(values, first, last)).toEqual(expected);
    }
  });
});
