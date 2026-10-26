import type { SampleSeries } from '../../../data/ChannelSampleBuffer';
import { orderedSamples } from '../plot/sampleWindow';

const CHUNK_FRAMES = 1024;
export interface ScalarPoint { time: number; value: number; }
export interface ScalarSeries { readonly length: number; readonly identity: object; at(index: number): ScalarPoint | undefined; }

export function fromSamples(samples: SampleSeries, offsetMs: number): ScalarSeries {
  const ordered = orderedSamples(samples);
  return { identity: ordered, length: ordered.length, at(index) {
    const sample = ordered.at(index);
    return sample && { time: (sample.timestampMs - offsetMs) / 1000, value: sample.value };
  } };
}

/** Compact frames belonging to a single message, with all components from one timestamp. */
export class FrameTrack {
  private chunks: Float64Array[] = [];
  readonly components: number;
  length = 0;
  generation = 0;
  private intervals: number[] = [];
  gapSeconds = 0.5;
  private preserveGaps: boolean;

  constructor(components: number, preserveGaps = false) { this.components = components; this.preserveGaps = preserveGaps; }

  clear(): void {
    this.chunks = []; this.length = 0; this.generation++; this.intervals = []; this.gapSeconds = 0.5;
  }

  append(time: number, values: readonly number[]): void {
    if (!Number.isFinite(time) || values.length !== this.components || !this.preserveGaps && values.some(value => !Number.isFinite(value))) return;
    const previous = this.time(this.length - 1);
    if (previous !== undefined && time > previous && this.intervals.length < 64) {
      this.intervals.push(time - previous);
      const sorted = [...this.intervals].sort((a, b) => a - b);
      this.gapSeconds = Math.max(0.5, sorted[Math.floor(sorted.length / 2)] * 5);
    }
    const stride = this.components + 1;
    const chunkIndex = Math.floor(this.length / CHUNK_FRAMES);
    const chunk = this.chunks[chunkIndex] ?? (this.chunks[chunkIndex] = new Float64Array(CHUNK_FRAMES * stride));
    const offset = this.length % CHUNK_FRAMES * stride;
    chunk[offset] = time;
    chunk.set(values, offset + 1);
    this.length++;
  }

  time(index: number): number | undefined {
    if (index < 0 || index >= this.length) return undefined;
    return this.chunks[Math.floor(index / CHUNK_FRAMES)][index % CHUNK_FRAMES * (this.components + 1)];
  }

  values(index: number): number[] {
    if (index < 0 || index >= this.length) return [];
    const offset = index % CHUNK_FRAMES * (this.components + 1) + 1;
    return Array.from(this.chunks[Math.floor(index / CHUNK_FRAMES)].subarray(offset, offset + this.components));
  }

  /** Last frame at or before time; duplicate timestamps resolve to the last frame. */
  indexAt(time: number): number {
    let low = 0, high = this.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.time(mid)! <= time) low = mid + 1; else high = mid;
    }
    return low - 1;
  }

  bracket(time: number, holdLatest: boolean): { left: number; right: number; ratio: number } | null {
    const left = this.indexAt(time);
    if (left < 0) return null;
    const start = this.time(left)!;
    if (start === time) return { left, right: left, ratio: 0 };
    if (left === this.length - 1) return holdLatest && time - start <= this.gapSeconds ? { left, right: left, ratio: 0 } : null;
    const end = this.time(left + 1)!;
    if (end - start > this.gapSeconds) return null;
    return { left, right: left + 1, ratio: (time - start) / (end - start) };
  }
}

/** Incrementally intersect message component streams, preserving coherent tuples. */
export class FrameTrackBuilder {
  readonly track: FrameTrack;
  private previous: { identity: object; length: number; first?: ScalarPoint; last?: ScalarPoint }[] = [];
  private positions: number[] = [];

  constructor(components: number) { this.track = new FrameTrack(components); }

  update(series: ScalarSeries[]): FrameTrack {
    const samePoint = (a?: ScalarPoint, b?: ScalarPoint) => a?.time === b?.time && Object.is(a?.value, b?.value);
    const appended = series.length === this.previous.length && series.every((source, index) => {
      const old = this.previous[index];
      return (source.length > old.length || (source.length === old.length && source.identity === old.identity))
        && (!old.length || (samePoint(source.at(0), old.first) && samePoint(source.at(old.length - 1), old.last)));
    });
    if (!appended) { this.track.clear(); this.positions = series.map(() => 0); }
    if (series.length === this.track.components && series.length) {
      while (series.every((source, index) => this.positions[index] < source.length)) {
        const points = series.map((source, index) => source.at(this.positions[index])!);
        const target = Math.max(...points.map(point => point.time));
        if (points.every(point => point.time === target)) {
          this.track.append(target, points.map(point => point.value));
          this.positions = this.positions.map(index => index + 1);
        } else {
          points.forEach((point, index) => { if (point.time < target || !Number.isFinite(point.time)) this.positions[index]++; });
        }
      }
    }
    this.previous = series.map(source => ({ identity: source.identity, length: source.length, first: source.at(0), last: source.at(source.length - 1) }));
    return this.track;
  }
}

