import { buildAlignedData, buildFacetedSeries } from '@src/components/session/plot/data';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { describe, expect, it } from 'vitest';

const sample = (timestampMs: number, value: number) => ({ sessionId: 's', channelKey: 'v', timestampMs, value });

describe('plot data from retained histories', () => {
  it('aligns independent channels without dropping source timestamps', () => {
    const a = ChannelSampleBuffer.from([sample(1, 10), sample(3, 30)]);
    const b = ChannelSampleBuffer.from([sample(2, 20), sample(3, 31)]);
    expect(buildAlignedData({ a, b }, ['a', 'b'], '', 5000000, 0, 'source-relative')).toEqual([
      [0.001, 0.002, 0.003], [10, null, 30], [null, 20, 31],
    ]);
  });

  it('interpolates custom X data only inside the Y source range', () => {
    const x = ChannelSampleBuffer.from([sample(0, 0), sample(2, 2), sample(4, 4)]);
    const y = ChannelSampleBuffer.from([sample(1, 10), sample(3, 30)]);
    expect(buildFacetedSeries(x, y)).toEqual([[2], [20]]);
  });
});
