import {
  ChannelSampleBuffer,
  type ChannelSampleMap,
  type SampleSeries,
} from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, TimelineMode } from '../../../models/plot';
import type { ChannelSample } from '../../../models/session';

const orderedCache = new WeakMap<SampleSeries, SampleSeries>();

/** Normal streams are already ordered. Sort only out-of-order immutable snapshots. */
export function orderedSamples(samples: SampleSeries): SampleSeries {
  if (samples instanceof ChannelSampleBuffer && samples.timeOrdered) return samples;
  const cached = orderedCache.get(samples);
  if (cached) return cached;
  let previous = -Infinity;
  let ordered = true;
  for (const sample of samples) {
    if (!Number.isFinite(sample.timestampMs) || sample.timestampMs < previous) {
      ordered = false;
      break;
    }
    previous = sample.timestampMs;
  }
  const result = ordered ? samples : [...samples]
    .filter(sample => Number.isFinite(sample.timestampMs))
    .sort((a, b) => a.timestampMs - b.timestampMs);
  orderedCache.set(samples, result);
  return result;
}

function bound(samples: SampleSeries, time: number, start: number, end: number, upper: boolean): number {
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const timestamp = samples.at(middle)!.timestampMs;
    if (timestamp < time || (upper && timestamp === time)) start = middle + 1;
    else end = middle;
  }
  return start;
}

export function sampleWindow(samples: SampleSeries, range?: PlotAxisRange): SampleSeries {
  const ordered = orderedSamples(samples);
  if (!range || ordered.length === 0) return ordered;
  const first = Math.max(0, bound(ordered, range.min, 0, ordered.length, false) - 1);
  const after = bound(ordered, range.max, first, ordered.length, true);
  const last = after < ordered.length
    ? bound(ordered, ordered.at(after)!.timestampMs, after, ordered.length, true) : ordered.length;
  // Keep the neighbours: clipping must preserve interpolation at either edge.
  return ordered.slice(first, last);
}

export function sampleTimeRange(
  map: ChannelSampleMap, keys: string[], origin: number, mode: TimelineMode,
): PlotAxisRange | null {
  let min = Infinity;
  let max = -Infinity;
  for (const key of keys) {
    const samples = sampleWindow(map[key] ?? []);
    if (!samples.length) continue;
    min = Math.min(min, samples.at(0)!.timestampMs);
    max = Math.max(max, samples.at(-1)!.timestampMs);
  }
  if (!Number.isFinite(min)) return null;
  const offset = mode === 'source-relative' ? 0 : origin;
  return { min: (min - offset) / 1000, max: (max - offset) / 1000 };
}

/** Merge sorted streams without building a timestamp Set and per-series Maps. */
export function alignTimeSeries(series: SampleSeries[], offset: number): (number | null)[][] {
  const xs: number[] = [];
  const ys: (number | null)[][] = series.map(() => []);
  const positions = series.map(() => 0);
  const heap: { key: number; sample: ChannelSample; }[] = [];
  const push = (key: number) => {
    const sample = series[key].at(positions[key]);
    if (!sample) return;
    let index = heap.length;
    heap.push({ key, sample });
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (heap[parent].sample.timestampMs <= sample.timestampMs) break;
      heap[index] = heap[parent];
      index = parent;
    }
    heap[index] = { key, sample };
  };
  const pop = () => {
    const root = heap[0];
    const tail = heap.pop()!;
    if (heap.length) {
      let index = 0;
      while (index * 2 + 1 < heap.length) {
        let child = index * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].sample.timestampMs < heap[child].sample.timestampMs) child++;
        if (heap[child].sample.timestampMs >= tail.sample.timestampMs) break;
        heap[index] = heap[child];
        index = child;
      }
      heap[index] = tail;
    }
    return root;
  };
  series.forEach((_, key) => push(key));
  const consumed: number[] = [];
  while (heap.length) {
    const timestamp = heap[0].sample.timestampMs;
    xs.push((timestamp - offset) / 1000);
    for (const values of ys) values.push(null);
    do {
      const { key, sample } = pop();
      // null means another channel owns this timestamp; NaN marks an actual missing result.
      ys[key][xs.length - 1] = Number.isFinite(sample.value) ? sample.value : NaN;
      positions[key]++;
      consumed.push(key);
    } while (heap.length && heap[0].sample.timestampMs === timestamp);
    // Consume one sample per channel in this row. Equal timestamps in the
    // same channel form another row, preserving every source value.
    for (const key of consumed) push(key);
    consumed.length = 0;
  }
  if (xs.length === 1) {
    xs.push(xs[0] + 0.001);
    ys.forEach(values => values.push(null));
  }
  return [xs, ...ys];
}
