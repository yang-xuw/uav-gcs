import { buildAlignedData, computeYRange } from '@src/components/session/plot/data';
import { sampleWindow } from '@src/components/session/plot/sampleWindow';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { describe, expect, it, vi } from 'vitest';

const sample = (timestampMs: number, value = timestampMs) => ({ sessionId: 's', channelKey: 'v', timestampMs, value });

describe('time-window plotting', () => {
  it('merges out-of-order timestamps and uses the last value of duplicates', () => {
    const values = ChannelSampleBuffer.from([sample(30, 3), sample(10, 1), sample(20, 2), sample(20, 4)]);
    expect(values.timeOrdered).toBe(false);
    expect(buildAlignedData({ v: values }, ['v'], '', 100, 0, 'source-relative'))
      .toEqual([[0.01, 0.02, 0.03], [1, 4, 3]]);
    expect(values.at(0)?.value).toBe(3);
  });

  it('applies retention by arrival order before sorting', () => {
    const values = ChannelSampleBuffer.from([sample(30), sample(10), sample(20)]);
    expect([...sampleWindow(values, 2)]).toEqual([sample(10), sample(20)]);
  });

  it('includes the last duplicate at the right interpolation neighbour', () => {
    const values = ChannelSampleBuffer.from([sample(0, 0), sample(100, 10), sample(100, 20)]);
    const data = buildAlignedData({ v: values }, ['v'], '', 100, 0, 'source-relative', { min: 0.02, max: 0.08 })!;
    expect(data).toEqual([[0, 0.1], [0, 20]]);
    const y = computeYRange(data, ['v'], new Set(), 0.02, 0.08, false);
    expect(y.min).toBeCloseTo(2.8);
    expect(y.max).toBeCloseTo(17.2);
  });

  it('finds a small visible window without scanning a large ordered history', () => {
    const values = ChannelSampleBuffer.from(Array.from({ length: 200_000 }, (_, i) => sample(i)));
    const at = vi.spyOn(values, 'at');
    const iterator = vi.spyOn(values, Symbol.iterator);
    const data = buildAlignedData({ v: values }, ['v'], '', 5_000_000, 0, 'source-relative', { min: 199, max: 199.1 })!;
    expect(data[0]).toHaveLength(103);
    expect(data[0][0]).toBe(198.999);
    expect(data[0].at(-1)).toBe(199.101);
    expect(at.mock.calls.length).toBeLessThan(200);
    expect(iterator).not.toHaveBeenCalled();
    expect(values.length).toBe(200_000);
  });

  it('keeps every retained ULG sample in the full view', () => {
    const values = ChannelSampleBuffer.from(Array.from({ length: 100_000 }, (_, i) => sample(i, Math.sin(i))));
    const data = buildAlignedData({ v: values }, ['v'], '', 5_000_000, 0, 'source-relative')!;
    expect(data[0]).toHaveLength(values.length);
    expect(data[1][42_123]).toBe(Math.sin(42_123));
  });

  it('converts runtime-relative windows back to source timestamps', () => {
    const values = ChannelSampleBuffer.from([sample(1000), sample(2000), sample(3000), sample(4000)]);
    expect(buildAlignedData({ v: values }, ['v'], '', 100, 1000, 'runtime-relative', { min: 0.5, max: 1.5 }))
      .toEqual([[0, 1, 2], [1000, 2000, 3000]]);
  });
});
