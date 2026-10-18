import { ChannelSampleBuffer, type SampleSeries } from '../../../data/ChannelSampleBuffer';

/** Yield between bounded copies so preparing a large worker job cannot freeze gestures. */
export async function packSamples(source: SampleSeries, start = 0, end = source.length, cancelled: () => boolean = () => false): Promise<Float64Array> {
  const result = new Float64Array(Math.max(0, end - start) * 2);
  for (let first = start; first < end; first += 32768) {
    if (cancelled()) throw new Error('Analysis cancelled');
    const last = Math.min(end, first + 32768);
    if (source instanceof ChannelSampleBuffer) result.set(source.copyNumericRange(first, last), (first - start) * 2);
    else for (let index = first; index < last; index++) {
      const sample = source.at(index)!;
      result[(index - start) * 2] = sample.timestampMs; result[(index - start) * 2 + 1] = sample.value;
    }
    if (last < end) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  return result;
}

export function sampleBounds(source: SampleSeries, min: number, max: number): [number, number] {
  const bound = (time: number, upper: boolean) => {
    let low = 0, high = source.length;
    while (low < high) {
      const mid = (low + high) >>> 1, sample = source.at(mid)!;
      if (sample.timestampMs < time || (upper && sample.timestampMs === time)) low = mid + 1; else high = mid;
    }
    return low;
  };
  return [bound(min, false), bound(max, true)];
}
