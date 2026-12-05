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

export interface SampleWindow {
  samples: SampleSeries;
  /** Whether the window reaches the first and the last retained sample. */
  atStart: boolean;
  atEnd: boolean;
}

/** The samples in `range` and one neighbour on each side, with where the window ends. */
export function boundedSampleWindow(samples: SampleSeries, range?: PlotAxisRange): SampleWindow {
  const ordered = orderedSamples(samples);
  if (!range || ordered.length === 0) return { samples: ordered, atStart: true, atEnd: true };
  const first = Math.max(0, bound(ordered, range.min, 0, ordered.length, false) - 1);
  const after = bound(ordered, range.max, first, ordered.length, true);
  const last = after < ordered.length
    ? bound(ordered, timeAt(ordered, after), after, ordered.length, true) : ordered.length;
  // Keep the neighbours: clipping must preserve interpolation at either edge.
  // A buffer window shares its chunks rather than creating one object per sample.
  const window = ordered instanceof ChannelSampleBuffer ? ordered.range(first, last) : ordered.slice(first, last);
  return { samples: window, atStart: first === 0, atEnd: last === ordered.length };
}

export function sampleWindow(samples: SampleSeries, range?: PlotAxisRange): SampleSeries {
  return boundedSampleWindow(samples, range).samples;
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
