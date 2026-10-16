import { buildAlignedData } from '@src/components/session/plot/data';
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

describe('1,000,000 retained samples across four channels', () => {
  const options = { time: 1000, iterations: 3, warmupTime: 100, warmupIterations: 1 };
  bench('previous full timestamp sort and maps', () => { previousFullAlignment(); }, options);
  bench('current full time merge', () => { buildAlignedData(samples, keys, '', 5_000_000, 0, 'source-relative'); }, options);
  bench('current five-second live window', () => {
    buildAlignedData(samples, keys, '', 5_000_000, 0, 'source-relative', { min: 995, max: 1000 });
  }, options);
});
