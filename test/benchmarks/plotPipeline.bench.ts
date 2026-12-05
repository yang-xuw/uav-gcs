import { computeYRange, PlotSeriesCache } from '@src/components/session/plot/data';
import { visiblePoints } from '@src/components/session/plot/lineDetail';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { bench, describe } from 'vitest';

const keys = ['a', 'b', 'c', 'd'];
const samples = Object.fromEntries(keys.map((key, channel) => [key,
  ChannelSampleBuffer.from(Array.from({ length: 250_000 }, (_, index) => ({
    sessionId: 'benchmark', channelKey: key, timestampMs: index * 4 + channel, value: Math.sin(index),
  }))),
]));

// Previous algorithm retained only here as a measurement baseline.
function previousFullAlignment() {
  const timestamps = new Set<number>();
  for (const key of keys) for (const sample of samples[key]) timestamps.add(sample.timestampMs);
  const sorted = [...timestamps].sort((a, b) => a - b);
  return [sorted.map(time => time / 1000), ...keys.map(key => {
    const values = new Map<number, number>();
    for (const sample of samples[key]) values.set(sample.timestampMs, sample.value);
    return sorted.map(time => values.get(time) ?? null);
  })];
}

const build = (range?: { min: number; max: number }) => new PlotSeriesCache().build(samples, keys, '', 0, 'source-relative', range);

describe('1,000,000 retained samples across four channels', () => {
  const options = { time: 1000, iterations: 3, warmupTime: 100, warmupIterations: 1 };
  const full = build()!;
  bench('previous full timestamp sort and maps', () => { previousFullAlignment(); }, options);
  bench('current full per-series build', () => { build(); }, options);
  bench('current five-second live window', () => { build({ min: 995, max: 1000 }); }, options);
  bench('auto Y range over the full view', () => { computeYRange(full, keys, new Set(), 0, 1000, true); }, options);
  // Points drawn for one new 1200-pixel view of every series, as each zoom frame does.
  let view = 0;
  bench('drawn points for a full view', () => {
    view += 1e-9;
    for (let index = 1; index < full.length; index++) {
      const [xs, ys] = full[index] as unknown as number[][];
      visiblePoints(xs, ys, view, 1000, 1200, true);
    }
  }, options);
});
