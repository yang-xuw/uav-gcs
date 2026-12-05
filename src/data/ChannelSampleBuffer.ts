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

  /** Numeric transfers for analysis workers, without allocating one object per sample. */
  copyNumericRange(start = 0, end = this.length): Float64Array {
    const first = Math.max(0, Math.min(this.length, Math.trunc(start)));
    const last = Math.max(first, Math.min(this.length, Math.trunc(end)));
    const numbers = new Float64Array((last - first) * 2);
    let source = this.offset + first, written = 0;
    while (written < numbers.length) {
      const chunk = this.chunks[Math.floor(source / CHUNK_SIZE)];
      const from = source % CHUNK_SIZE * 2;
      const count = Math.min(numbers.length - written, chunk.numbers.length - from);
      numbers.set(chunk.numbers.subarray(from, from + count), written);
      written += count; source += count / 2;
    }
    return numbers;
  }

  takeFirst(length: number): ChannelSampleBuffer {
    const retained = Math.max(0, Math.min(this.length, Math.trunc(length)));
    if (retained === this.length) return this;
    if (!retained) return ChannelSampleBuffer.empty;
    const end = this.offset + retained;
    const chunks = this.chunks.slice(0, Math.ceil(end / CHUNK_SIZE));
    const remainder = end % CHUNK_SIZE;
    if (remainder) {
      const last = chunks[chunks.length - 1];
      chunks[chunks.length - 1] = { ...last, numbers: last.numbers.slice(0, remainder * 2),
        identityIndices: last.identityIndices?.slice(0, remainder) ?? null };
    }
    return new ChannelSampleBuffer(chunks, this.offset, retained, this.timeOrdered);
  }

  /** Appends interleaved timestamp/value pairs without creating sample objects. */
  appendNumeric(identity: SampleIdentity, numbers: Float64Array): ChannelSampleBuffer {
    if (numbers.length % 2) throw new Error('Expected timestamp/value pairs');
    if (!numbers.length) return this;
    const last = this.chunks.at(-1);
    const prefix = last && last.numbers.length < CHUNK_SIZE * 2 ? last : null;
    if (prefix && (prefix.identities.length !== 1 || !sameIdentity(prefix.identities[0], identity))) {
      // Finish a partial chunk of another identity with per-sample identity indices.
      const fill = Math.min(numbers.length, CHUNK_SIZE * 2 - prefix.numbers.length);
      return this.append(numericSamples(identity, numbers.subarray(0, fill)))
        .appendNumeric(identity, numbers.subarray(fill));
    }
    const chunks = [...this.chunks];
    const prefixLength = prefix?.numbers.length ?? 0;
    let consumed = 0;
    if (prefix) chunks.pop();
    do {
      const before = consumed === 0 ? prefixLength : 0;
      const count = Math.min(CHUNK_SIZE * 2 - before, numbers.length - consumed);
      const data = new Float64Array(before + count);
      if (before) data.set(prefix!.numbers);
      data.set(numbers.subarray(consumed, consumed + count), before);
      chunks.push({ numbers: data, identities: [identity], identityIndices: null,
        estimatedBytes: 512 + data.byteLength + JSON.stringify(identity).length * 2 });
      consumed += count;
    } while (consumed < numbers.length);
    let ordered = this.timeOrdered, previous = this.at(-1)?.timestampMs ?? -Infinity;
    for (let index = 0; index < numbers.length; index += 2) {
      const time = numbers[index];
      if (!Number.isFinite(time) || time < previous) ordered = false;
      previous = time;
    }
    return new ChannelSampleBuffer(chunks, this.offset, this.length + numbers.length / 2, ordered);
  }
}

function numericSamples(identity: SampleIdentity, numbers: Float64Array): ChannelSample[] {
  const samples: ChannelSample[] = [];
  for (let index = 0; index < numbers.length; index += 2) {
    samples.push({ ...identity, timestampMs: numbers[index], value: numbers[index + 1] });
  }
  return samples;
}

function timestampsOrdered(samples: readonly ChannelSample[]): boolean {
  return samples.every((sample, index) => Number.isFinite(sample.timestampMs)
    && (index === 0 || samples[index - 1].timestampMs <= sample.timestampMs));
}

/** Plot algorithms also accept plain arrays from fixtures and persisted archives. */
export type SampleSeries = readonly ChannelSample[] | ChannelSampleBuffer;
export type ChannelSampleMap = Record<string, SampleSeries>;
