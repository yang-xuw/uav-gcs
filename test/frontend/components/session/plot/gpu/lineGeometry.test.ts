import { packLine, splitCoordinate } from '@src/components/session/plot/gpu/lineGeometry';
import { expect, it } from 'vitest';

it('preserves microsecond positions on long timelines without changing the source data', () => {
  const epoch = 1_760_000_000;
  const xs = [epoch, epoch + 600, epoch + 600.000001, epoch + 600.000002];
  const ys = [1e12, 1e12 + 1, 1e12 + 1.001, 1e12 + 1.002];
  const source = structuredClone({ xs, ys });
  const packed = packLine(xs, ys, true);
  const min = xs[1] - packed.origin[0];
  const [mh, ml] = splitCoordinate(min);
  const xh = packed.vertices[8];
  const xl = packed.vertices[9];
  const gpuDelta = Math.fround(Math.fround(xh - mh) + Math.fround(xl - ml));
  const expected = xs[2] - xs[1];
  expect(Math.abs(gpuDelta - expected) / 0.001 * 2000).toBeLessThan(0.001);
  expect({ xs, ys }).toEqual(source);
  expect(packed.vertices.length).toBe(xs.length * 4);
  expect(packed.runs).toEqual([{ first: 0, count: 3 }]);
});

it('honours gaps and duplicate X values as segment runs', () => {
  const xs = [0, 1, 1, 2, 3, 4, 5];
  const ys = [0, 1, 3, null, 5, 6, 7];
  const joined = packLine(xs, ys, true);
  expect(joined.vertices.length).toBe(6 * 4);
  expect(joined.runs).toEqual([{ first: 0, count: 5 }]);
  expect(packLine(xs, ys, false).runs).toEqual([{ first: 0, count: 2 }, { first: 3, count: 2 }]);
  expect(packLine(xs, [0, 1, NaN, 3, 4, 5, 6], true).runs).toEqual([{ first: 0, count: 1 }, { first: 2, count: 3 }]);
});

it('packs only the ordered points it is given, breaking at undrawable ones', () => {
  const xs = [0, 1, 2, 3, 4, 5, 6];
  const ys = [0, 9, 1, NaN, 2, 8, 3];
  const packed = packLine(xs, ys, true, [0, 1, 3, 4, 6]);
  expect([...packed.vertices].filter((_, index) => index % 4 === 0)).toEqual([0, 1, 4, 6]);
  expect(packed.runs).toEqual([{ first: 0, count: 1 }, { first: 2, count: 1 }]);
});

it('omits invalid and isolated points of unordered XY data', () => {
  const xs = [3, 1, NaN, 5, 2, 9];
  const ys = [0, 1, 2, 3, Infinity, 4];
  expect(packLine(xs, ys, false).runs).toEqual([{ first: 0, count: 1 }]);
  expect(packLine([], [], true).runs).toEqual([]);
  expect(packLine([1], [1], true).runs).toEqual([]);
});

it('rejects ranges that cannot be encoded, allowing a Canvas fallback', () => {
  expect(() => packLine([0, 1e300], [0, 1], true)).toThrow('precision');
});
