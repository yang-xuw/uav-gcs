import type { ChannelSample } from '../models/session';

const CHUNK_SIZE = 1024;

/** Immutable sample history. Appends share completed chunks with older snapshots. */
export class ChannelSampleBuffer implements Iterable<ChannelSample> {
  private readonly chunks: readonly (readonly ChannelSample[])[];
  private readonly offset: number;
  readonly length: number;
  readonly timeOrdered: boolean;

  get bytesPerSample(): number {
    const first = this.at(0);
    return first ? 192 + 2 * (first.sessionId.length + first.channelKey.length
      + (first.peerId?.length ?? 0) + (first.peerAddr?.length ?? 0)) : 192;
  }
  get estimatedBytes(): number {
    return this.length ? (this.length + this.offset) * this.bytesPerSample + this.chunks.length * 32 : 0;
  }

  private constructor(
    chunks: readonly (readonly ChannelSample[])[],
    offset: number,
    length: number,
    timeOrdered = true,
  ) {
    this.chunks = chunks;
    this.offset = offset;
    this.length = length;
    this.timeOrdered = timeOrdered;
  }

  static readonly empty = new ChannelSampleBuffer([], 0, 0);

  static from(samples: readonly ChannelSample[]): ChannelSampleBuffer {
    const chunks: ChannelSample[][] = [];
    for (let index = 0; index < samples.length; index += CHUNK_SIZE) {
      chunks.push(samples.slice(index, index + CHUNK_SIZE));
    }
    return new ChannelSampleBuffer(chunks, 0, samples.length, timestampsOrdered(samples));
  }

  append(samples: readonly ChannelSample[], limit: number): ChannelSampleBuffer {
    const capacity = Math.max(0, Math.trunc(limit));
    if (capacity === 0) return ChannelSampleBuffer.empty;
    if (samples.length >= capacity) return ChannelSampleBuffer.from(samples.slice(-capacity));
    if (samples.length === 0) return this.retainLast(capacity);

    const chunks = [...this.chunks];
    const last = chunks[chunks.length - 1];
    let consumed = 0;
    if (last && last.length < CHUNK_SIZE) {
      consumed = Math.min(CHUNK_SIZE - last.length, samples.length);
      chunks[chunks.length - 1] = [...last, ...samples.slice(0, consumed)];
    }
    for (let index = consumed; index < samples.length; index += CHUNK_SIZE) {
      chunks.push(samples.slice(index, index + CHUNK_SIZE));
    }
    const timeOrdered = this.timeOrdered && timestampsOrdered(samples)
      && (this.length === 0 || this.at(-1)!.timestampMs <= samples[0].timestampMs);
    return new ChannelSampleBuffer(chunks, this.offset, this.length + samples.length, timeOrdered).retainLast(capacity);
  }

  retainLast(limit: number): ChannelSampleBuffer {
    const retained = Math.max(0, Math.min(this.length, Math.trunc(limit)));
    if (retained === this.length) return this;
    if (retained === 0) return ChannelSampleBuffer.empty;
    const start = this.offset + this.length - retained;
    return new ChannelSampleBuffer(this.chunks.slice(Math.floor(start / CHUNK_SIZE)), start % CHUNK_SIZE, retained, this.timeOrdered);
  }

  at(index: number): ChannelSample | undefined {
    const relative = index < 0 ? this.length + index : index;
    if (relative < 0 || relative >= this.length) return undefined;
    const absolute = this.offset + relative;
    return this.chunks[Math.floor(absolute / CHUNK_SIZE)]?.[absolute % CHUNK_SIZE];
  }

  *[Symbol.iterator](): Iterator<ChannelSample> {
    for (let index = 0; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index];
      for (let item = index === 0 ? this.offset : 0; item < chunk.length; item += 1) {
        yield chunk[item];
      }
    }
  }

  some(predicate: (sample: ChannelSample) => boolean): boolean {
    for (const sample of this) if (predicate(sample)) return true;
    return false;
  }

  slice(start = 0, end = this.length): ChannelSample[] {
    const normalize = (index: number) => Math.min(this.length, Math.max(0, index < 0 ? this.length + index : index));
    const first = normalize(start);
    const last = normalize(end);
    const result: ChannelSample[] = [];
    for (let index = first; index < last; index += 1) result.push(this.at(index)!);
    return result;
  }

  toArray(): ChannelSample[] { return this.slice(); }
}

function timestampsOrdered(samples: readonly ChannelSample[]): boolean {
  return samples.every((sample, index) => Number.isFinite(sample.timestampMs)
    && (index === 0 || samples[index - 1].timestampMs <= sample.timestampMs));
}

/** Plot algorithms also accept plain arrays from fixtures and persisted archives. */
export type SampleSeries = readonly ChannelSample[] | ChannelSampleBuffer;
export type ChannelSampleMap = Record<string, SampleSeries>;
