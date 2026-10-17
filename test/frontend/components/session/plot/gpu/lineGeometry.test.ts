import { packLine, splitCoordinate, visibleLineRuns } from '@src/components/session/plot/gpu/lineGeometry';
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
  expect(packed.indices).toBeNull();
  expect(packed.count).toBe(xs.length);
});

it('retains every finite point and honours gaps, duplicate X values and viewport neighbours', () => {
  const xs = [0, 1, 1, 2, 3, 4, 5];
  const ys = [0, 1, 3, null, 5, 6, 7];
  const joined = packLine(xs, ys, true);
  expect([...joined.indices!]).toEqual([0, 1, 2, 4, 5, 6]);
  expect(visibleLineRuns(joined, xs, 1, 2, true)).toEqual([{ first: 0, count: 3 }]);
  expect(visibleLineRuns(joined, xs, 2.1, 2.9, true)).toEqual([{ first: 2, count: 1 }]);
  expect(visibleLineRuns(joined, xs, 6, 7, true)).toEqual([]);
  const split = packLine(xs, ys, false);
  expect(split.runs).toEqual([{ first: 0, count: 3 }, { first: 3, count: 3 }]);
  expect(visibleLineRuns(split, xs, 0, 5, true)).toEqual([{ first: 0, count: 2 }, { first: 3, count: 2 }]);
});

it('preserves unordered XY segments and omits invalid or isolated points', () => {
  const xs = [3, 1, NaN, 5, 2, 9];
  const ys = [0, 1, 2, 3, Infinity, 4];
  const line = packLine(xs, ys, false);
  expect(visibleLineRuns(line, xs, 2, 3, false)).toEqual([{ first: 0, count: 1 }]);
  expect(visibleLineRuns(packLine([], [], true), [], 0, 1, true)).toEqual([]);
  expect(visibleLineRuns(packLine([1], [1], true), [1], 0, 2, true)).toEqual([]);
});

it('rejects ranges that cannot be encoded, allowing a Canvas fallback', () => {
  expect(() => packLine([0, 1e300], [0, 1], true)).toThrow('precision');
});
