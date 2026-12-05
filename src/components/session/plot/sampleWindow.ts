import {
  ChannelSampleBuffer,
  type ChannelSampleMap,
  type SampleSeries,
} from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, TimelineMode } from '../../../models/plot';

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

function timeAt(samples: SampleSeries, index: number): number {
  return samples instanceof ChannelSampleBuffer ? samples.timeAt(index) : samples[index].timestampMs;
}

function bound(samples: SampleSeries, time: number, start: number, end: number, upper: boolean): number {
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const timestamp = timeAt(samples, middle);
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
    ? bound(ordered, timeAt(ordered, after), after, ordered.length, true) : ordered.length;
  // Keep the neighbours: clipping must preserve interpolation at either edge.
  // A buffer window shares its chunks rather than creating one object per sample.
  return ordered instanceof ChannelSampleBuffer ? ordered.range(first, last) : ordered.slice(first, last);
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

/** Interleaved timestamp/value pairs of an ordered series. */
function numericPairs(samples: SampleSeries): Float64Array {
  if (samples instanceof ChannelSampleBuffer) return samples.copyNumericRange();
  const pairs = new Float64Array(samples.length * 2);
  samples.forEach((sample, index) => {
    pairs[index * 2] = sample.timestampMs;
    pairs[index * 2 + 1] = sample.value;
  });
  return pairs;
}

/**
 * Merge sorted streams into one shared X array. Each row takes at most one sample from
 * every series, so equal timestamps within a series form further rows and every source
 * value is kept. `null` marks a row another series owns; NaN marks an actual missing value.
 */
export function alignTimeSeries(series: SampleSeries[], offset: number): (number | null)[][] {
  const columns = series.map(numericPairs);
  const positions = columns.map(() => 0);
  let remaining = columns.reduce((sum, column) => sum + column.length, 0);
  // One merge pass records row times and each sample's row in typed arrays.
  const rowTimes = new Float64Array(remaining / 2);
  const sampleRows = columns.map(column => new Uint32Array(column.length / 2));
  let rows = 0;
  while (remaining > 0) {
    let timestamp = Infinity;
    for (let key = 0; key < columns.length; key++) {
      const position = positions[key];
      if (position < columns[key].length && columns[key][position] < timestamp) timestamp = columns[key][position];
    }
    rowTimes[rows] = timestamp;
    const before = remaining;
    for (let key = 0; key < columns.length; key++) {
      const position = positions[key];
      if (position < columns[key].length && columns[key][position] === timestamp) {
        sampleRows[key][position / 2] = rows;
        positions[key] = position + 2;
        remaining -= 2;
      }
    }
    // sampleWindow orders its windows and drops NaN timestamps; stop rather than spin if not.
    if (remaining === before) break;
    rows++;
  }
  // Pre-sized all-number arrays store unboxed doubles and fill faster than push.
  const xs = new Array<number>(rows === 1 ? 2 : rows).fill(0);
  for (let row = 0; row < rows; row++) xs[row] = (rowTimes[row] - offset) / 1000;
  if (rows === 1) xs[1] = xs[0] + 0.001;
  const ys = columns.map((column, key) => {
    const count = column.length / 2;
    if (count === xs.length) {
      // This series owns every row, so it needs no null alignment holes.
      const values = new Array<number>(count).fill(0);
      for (let index = 0; index < count; index++) {
        const value = column[index * 2 + 1];
        values[index] = Number.isFinite(value) ? value : NaN;
      }
      return values;
    }
    // Writing into a pre-sized array is several times faster than pushing
    // a mixture of null and numbers one row at a time.
    const values = new Array<number | null>(xs.length).fill(null);
    for (let index = 0; index < count; index++) {
      const value = column[index * 2 + 1];
      values[sampleRows[key][index]] = Number.isFinite(value) ? value : NaN;
    }
    return values;
  });
  return [xs, ...ys];
}
