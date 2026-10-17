import type { ChannelSample } from '../models/session';

const CHUNK_SIZE = 1024;

type SampleIdentity = Pick<ChannelSample, 'sessionId' | 'channelKey' | 'peerId' | 'peerAddr'>;

interface SampleChunk {
  // Interleaved timestamp/value pairs retain JavaScript's double precision.
  numbers: Float64Array;
  identities: readonly SampleIdentity[];
  identityIndices: Uint16Array | null;
  estimatedBytes: number;
}

function sameIdentity(left: SampleIdentity, right: SampleIdentity): boolean {
  return left.sessionId === right.sessionId && left.channelKey === right.channelKey
    && left.peerId === right.peerId && left.peerAddr === right.peerAddr;
}

function sampleIdentity(sample: ChannelSample): SampleIdentity {
  return {
    sessionId: sample.sessionId, channelKey: sample.channelKey,
    ...(sample.peerId === undefined ? {} : { peerId: sample.peerId }),
    ...(sample.peerAddr === undefined ? {} : { peerAddr: sample.peerAddr }),
  };
}

function makeChunk(samples: readonly ChannelSample[], prefix?: SampleChunk): SampleChunk {
  const prefixLength = prefix ? prefix.numbers.length / 2 : 0;
  const length = prefixLength + samples.length;
  const numbers = new Float64Array(length * 2);
  if (prefix) numbers.set(prefix.numbers);
  const identities = prefix ? [...prefix.identities] : [sampleIdentity(samples[0])];
  let identityIndices = prefix?.identityIndices ? new Uint16Array(length) : null;
  if (prefix?.identityIndices) identityIndices!.set(prefix.identityIndices);
  let identityIndex = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const index = prefixLength + i;
    numbers[index * 2] = sample.timestampMs;
    numbers[index * 2 + 1] = sample.value;
    if (!sameIdentity(identities[identityIndex], sample)) {
      identityIndex = identities.findIndex(identity => sameIdentity(identity, sample));
      if (identityIndex < 0) {
        identityIndex = identities.length;
        identities.push(sampleIdentity(sample));
      }
      identityIndices ??= new Uint16Array(length);
    }
    if (identityIndices) identityIndices[index] = identityIndex;
  }
  const identityBytes = identities.reduce((total, identity) => total + 128 + 2 * (
    identity.sessionId.length + identity.channelKey.length + (identity.peerId?.length ?? 0) + (identity.peerAddr?.length ?? 0)
  ), 0);
  return {
    numbers, identities, identityIndices,
    estimatedBytes: 256 + numbers.byteLength + identityBytes + (identityIndices ? 96 + identityIndices.byteLength : 0),
  };
}

function readSample(chunk: SampleChunk, index: number): ChannelSample {
  return {
    ...chunk.identities[chunk.identityIndices?.[index] ?? 0],
    timestampMs: chunk.numbers[index * 2], value: chunk.numbers[index * 2 + 1],
  };
}

/** Immutable numeric history. Completed chunks are shared; sample objects are materialized only when read. */
export class ChannelSampleBuffer implements Iterable<ChannelSample> {
  private readonly chunks: readonly SampleChunk[];
  private readonly offset: number;
  readonly length: number;
  readonly timeOrdered: boolean;
  readonly estimatedBytes: number;

  get bytesPerSample(): number {
    return this.length ? this.estimatedBytes / (this.length + this.offset) : 16;
  }

  private constructor(
    chunks: readonly SampleChunk[],
    offset: number,
    length: number,
    timeOrdered = true,
  ) {
    this.chunks = chunks;
    this.offset = offset;
    this.length = length;
    this.timeOrdered = timeOrdered;
    // Include the complete backing chunk, even when its oldest entries are outside the retained range.
    this.estimatedBytes = length ? 128 + chunks.length * 8 + chunks.reduce((sum, chunk) => sum + chunk.estimatedBytes, 0) : 0;
  }

  static readonly empty = new ChannelSampleBuffer([], 0, 0);

  static from(samples: readonly ChannelSample[]): ChannelSampleBuffer {
    const chunks: SampleChunk[] = [];
    for (let index = 0; index < samples.length; index += CHUNK_SIZE) {
      chunks.push(makeChunk(samples.slice(index, index + CHUNK_SIZE)));
    }
    return new ChannelSampleBuffer(chunks, 0, samples.length, timestampsOrdered(samples));
  }

  append(samples: readonly ChannelSample[]): ChannelSampleBuffer {
    if (samples.length === 0) return this;

    const chunks = [...this.chunks];
    const last = chunks[chunks.length - 1];
    let consumed = 0;
    if (last && last.numbers.length / 2 < CHUNK_SIZE) {
      consumed = Math.min(CHUNK_SIZE - last.numbers.length / 2, samples.length);
      chunks[chunks.length - 1] = makeChunk(samples.slice(0, consumed), last);
    }
    for (let index = consumed; index < samples.length; index += CHUNK_SIZE) {
      chunks.push(makeChunk(samples.slice(index, index + CHUNK_SIZE)));
    }
    const timeOrdered = this.timeOrdered && timestampsOrdered(samples)
      && (this.length === 0 || this.at(-1)!.timestampMs <= samples[0].timestampMs);
    return new ChannelSampleBuffer(chunks, this.offset, this.length + samples.length, timeOrdered);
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
    if (!Number.isInteger(relative) || relative < 0 || relative >= this.length) return undefined;
    const absolute = this.offset + relative;
    return readSample(this.chunks[Math.floor(absolute / CHUNK_SIZE)], absolute % CHUNK_SIZE);
  }

  *[Symbol.iterator](): Iterator<ChannelSample> {
    for (let index = 0; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index];
      for (let item = index === 0 ? this.offset : 0; item < chunk.numbers.length / 2; item += 1) {
        yield readSample(chunk, item);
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
