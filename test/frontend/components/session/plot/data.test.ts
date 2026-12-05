import { buildFacetedSeries, computeYRange, PlotSeriesCache } from '@src/components/session/plot/data';
import { rangeExtent } from '@src/components/session/plot/lineDetail';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { describe, expect, it } from 'vitest';

const sample = (timestampMs: number, value: number) => ({ sessionId: 's', channelKey: 'v', timestampMs, value });

describe('plot data from retained histories', () => {
  it('keeps independent channels at their own source timestamps', () => {
    const a = ChannelSampleBuffer.from([sample(1, 10), sample(3, 30)]);
    const b = ChannelSampleBuffer.from([sample(2, 20), sample(3, 31)]);
    expect(new PlotSeriesCache().build({ a, b }, ['a', 'b'], '', 0, 'source-relative')).toEqual([
      null, [[0.001, 0.003], [10, 30]], [[0.002, 0.003], [20, 31]],
    ]);
  });

  it('rebuilds only series whose history changed or whose window no longer covers the view', () => {
    const series = (count: number, key: string) => ChannelSampleBuffer.from(
      Array.from({ length: count }, (_, index) => ({ ...sample(index * 10, index), channelKey: key })));
    const cache = new PlotSeriesCache();
    const a = series(1000, 'a');
    const b = series(1000, 'b');
    const build = (map: Record<string, ChannelSampleBuffer>, min: number, max: number) =>
      cache.build(map, Object.keys(map), '', 0, 'source-relative', { min, max })!;
    const full = cache.build({ a }, ['a'], '', 0, 'source-relative')!;
    // Adding a field rebuilds only the new series.
    const added = build({ a, b }, 9, 12);
    expect(added[1]).toBe(full[1]);
    // b's window reaches the end of its history, so it also covers views past that end.
    const zoomed = build({ a, b }, 9.5, 20);
    expect(zoomed[1]).toBe(full[1]);
    expect(zoomed[2]).toBe(added[2]);
    const earlier = build({ a, b }, 5, 6);
    expect(earlier[1]).toBe(full[1]);
    expect(earlier[2]).not.toBe(added[2]);
    // New samples replace one history and rebuild only that series, for the requested window.
    const grown = a.appendNumeric({ sessionId: 's', channelKey: 'a' }, new Float64Array([10_000, 1]));
    const next = build({ a: grown, b }, 5, 6);
    expect(next[1]).not.toBe(full[1]);
    expect(next[2]).toBe(earlier[2]);
    expect((next[1] as unknown as number[][])[0]).toEqual(Array.from({ length: 103 }, (_, index) => (499 + index) / 100));
  });

  it('finds value extents and auto Y ranges from block indices', () => {
    const values = Array.from({ length: 10_000 }, (_, index) => Math.sin(index / 50) * (index === 7_777 ? 0 : 1));
    values[4_321] = 5;
    values[9_000] = NaN;
    expect(rangeExtent(values)).toEqual({ min: Math.min(...values.filter(Number.isFinite)), max: 5 });
    expect(rangeExtent([NaN, null])).toBeNull();
    const xs = values.map((_, index) => index);
    const data = [null, [xs, values]] as unknown as Parameters<typeof computeYRange>[0];
    const visible = values.slice(100, 9_901).filter(Number.isFinite);
    const range = computeYRange(data, ['v'], new Set(), 100, 9_900, true);
    const pad = (5 - Math.min(...visible)) * 0.1;
    expect(range.min).toBeCloseTo(Math.min(...visible) - pad);
    expect(range.max).toBeCloseTo(5 + pad);
    expect(computeYRange(data, ['v'], new Set(), 4_400, 4_500, true).max).toBeLessThan(2);
  });

  it('interpolates custom X data only inside the Y source range', () => {
    const x = ChannelSampleBuffer.from([sample(0, 0), sample(2, 2), sample(4, 4)]);
    const y = ChannelSampleBuffer.from([sample(1, 10), sample(3, 30)]);
    expect(buildFacetedSeries(x, y)).toEqual([[2], [20]]);
  });
});
