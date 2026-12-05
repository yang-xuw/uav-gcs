import { computeYRange, PlotSeriesCache } from '@src/components/session/plot/data';
import { sampleWindow } from '@src/components/session/plot/sampleWindow';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { describe, expect, it, vi } from 'vitest';

const sample = (timestampMs: number, value = timestampMs) => ({ sessionId: 's', channelKey: 'v', timestampMs, value });
const buildPlotData = (...args: Parameters<PlotSeriesCache['build']>) => new PlotSeriesCache().build(...args);

describe('time-window plotting', () => {
  it('orders timestamps while retaining every value with a duplicate timestamp', () => {
    const values = ChannelSampleBuffer.from([sample(30, 3), sample(10, 1), sample(20, 2), sample(20, 4)]);
    expect(values.timeOrdered).toBe(false);
    expect(buildPlotData({ v: values }, ['v'], '', 0, 'source-relative'))
      .toEqual([null, [[0.01, 0.02, 0.02, 0.03], [1, 2, 4, 3]]]);
    expect(values.at(0)?.value).toBe(3);
  });

  it('keeps each channel at its own timestamps, with missing values as NaN gaps', () => {
    const a = ChannelSampleBuffer.from([sample(10, 1), sample(20, NaN), sample(20, 3), sample(40, 4)]);
    const b = [{ ...sample(20, 5), channelKey: 'b' }, { ...sample(30, 6), channelKey: 'b' }];
    expect(buildPlotData({ a, b }, ['a', 'b'], '', 0, 'source-relative')).toEqual([
      null,
      [[0.01, 0.02, 0.02, 0.04], [1, NaN, 3, 4]],
      [[0.02, 0.03], [5, 6]],
    ]);
    // A window of a buffer is a view of its chunks, still bounded to the window.
    const window = sampleWindow(a, { min: 25, max: 35 });
    expect(window).toBeInstanceOf(ChannelSampleBuffer);
    expect([...window].map(item => item.timestampMs)).toEqual([20, 40]);
  });

  it('orders all retained samples without truncating history', () => {
    const values = ChannelSampleBuffer.from([sample(30), sample(10), sample(20)]);
    expect([...sampleWindow(values)]).toEqual([sample(10), sample(20), sample(30)]);
  });

  it('includes the last duplicate at the right interpolation neighbour', () => {
    const values = ChannelSampleBuffer.from([sample(0, 0), sample(100, 10), sample(100, 20)]);
    const data = buildPlotData({ v: values }, ['v'], '', 0, 'source-relative', { min: 0.02, max: 0.08 })!;
    expect(data).toEqual([null, [[0, 0.1, 0.1], [0, 10, 20]]]);
    const y = computeYRange(data, ['v'], new Set(), 0.02, 0.08, true);
    expect(y.min).toBeCloseTo(1.4);
    expect(y.max).toBeCloseTo(8.6);
  });

  it('finds a small visible window without scanning a large ordered history', () => {
    const values = ChannelSampleBuffer.from(Array.from({ length: 200_000 }, (_, i) => sample(i)));
    const at = vi.spyOn(values, 'at');
    const iterator = vi.spyOn(values, Symbol.iterator);
    const data = buildPlotData({ v: values }, ['v'], '', 0, 'source-relative', { min: 199, max: 199.1 })!;
    const [xs] = data[1] as unknown as number[][];
    expect(xs).toHaveLength(103);
    expect(xs[0]).toBe(198.999);
    expect(xs.at(-1)).toBe(199.101);
    expect(at.mock.calls.length).toBeLessThan(200);
    expect(iterator).not.toHaveBeenCalled();
    expect(values.length).toBe(200_000);
  });

  it('keeps every retained ULG sample in the full view', () => {
    const values = ChannelSampleBuffer.from(Array.from({ length: 100_000 }, (_, i) => sample(i, Math.sin(i))));
    const data = buildPlotData({ v: values }, ['v'], '', 0, 'source-relative')!;
    const [xs, ys] = data[1] as unknown as number[][];
    expect(xs).toHaveLength(values.length);
    expect(ys[42_123]).toBe(Math.sin(42_123));
  });

  it('converts runtime-relative windows back to source timestamps', () => {
    const values = ChannelSampleBuffer.from([sample(1000), sample(2000), sample(3000), sample(4000)]);
    expect(buildPlotData({ v: values }, ['v'], '', 1000, 'runtime-relative', { min: 0.5, max: 1.5 }))
      .toEqual([null, [[0, 1, 2], [1000, 2000, 3000]]]);
  });
});
