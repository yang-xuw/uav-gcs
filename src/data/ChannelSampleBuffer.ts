import type { ChannelSample } from '../models/session';

const CHUNK_SIZE = 1024;

type SampleIdentity = Pick<ChannelSample, 'sessionId' | 'channelKey' | 'peerId' | 'peerAddr'>;

interface SampleChunk {
  // Interleaved timestamp/value pairs retain JavaScript's double precision.
  // Numeric chunks reserve capacity beyond the pairs written so far.
  numbers: Float64Array;
  /** Pairs written by the buffer that extended this chunk furthest. A buffer may
   * write its spare capacity in place only while it ends exactly here; earlier
   * snapshots read no further than their own length. */
  filled: number;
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

function makeChunk(samples: readonly ChannelSample[], prefix?: SampleChunk, prefixLength = 0): SampleChunk {
  const length = prefixLength + samples.length;
  const numbers = new Float64Array(length * 2);
  if (prefix) numbers.set(prefix.numbers.subarray(0, prefixLength * 2));
  const identities = prefix ? [...prefix.identities] : [sampleIdentity(samples[0])];
  let identityIndices = prefix?.identityIndices ? new Uint16Array(length) : null;
  if (prefix?.identityIndices) identityIndices!.set(prefix.identityIndices.subarray(0, prefixLength));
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
    numbers, filled: length, identities, identityIndices,
    estimatedBytes: 256 + numbers.byteLength + identityBytes + (identityIndices ? 96 + identityIndices.byteLength : 0),
  };
}

/** A single-identity chunk with room for `capacity` pairs, holding a copy of `prefix`. */
function numericChunk(identity: SampleIdentity, capacity: number, prefix?: Float64Array): SampleChunk {
  const numbers = new Float64Array(capacity * 2);
  if (prefix) numbers.set(prefix);
  return {
    numbers, filled: (prefix?.length ?? 0) / 2, identities: [identity], identityIndices: null,
    estimatedBytes: 512 + numbers.byteLength + JSON.stringify(identity).length * 2,
  };
}

/** Grow small tails geometrically; a full chunk never needs more than CHUNK_SIZE. */
function chunkCapacity(needed: number): number {
  return Math.min(CHUNK_SIZE, Math.max(64, needed * 2));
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
  private readonly chunkBytes: number;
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
    chunkBytes = chunks.reduce((sum, chunk) => sum + chunk.estimatedBytes, 0),
  ) {
    this.chunks = chunks;
    this.offset = offset;
    this.length = length;
    this.timeOrdered = timeOrdered;
    this.chunkBytes = chunkBytes;
    // Include the complete backing chunk, even when its oldest entries are outside the retained range.
    this.estimatedBytes = length ? 128 + chunks.length * 8 + chunkBytes : 0;
  }

  /** Pairs of the last chunk that belong to this buffer; every other chunk is full. */
  private lastChunkLength(): number {
    return this.offset + this.length - (this.chunks.length - 1) * CHUNK_SIZE;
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
    const lastLength = last ? this.lastChunkLength() : CHUNK_SIZE;
    let consumed = 0;
    if (last && lastLength < CHUNK_SIZE) {
      consumed = Math.min(CHUNK_SIZE - lastLength, samples.length);
      chunks[chunks.length - 1] = makeChunk(samples.slice(0, consumed), last, lastLength);
    }
    for (let index = consumed; index < samples.length; index += CHUNK_SIZE) {
      chunks.push(makeChunk(samples.slice(index, index + CHUNK_SIZE)));
    }
    const timeOrdered = this.timeOrdered && timestampsOrdered(samples)
      && (this.length === 0 || this.timeAt(this.length - 1) <= samples[0].timestampMs);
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

  /** The timestamp at `index`, without creating a sample object. `index` must be in range. */
  timeAt(index: number): number {
    const absolute = this.offset + index;
    return this.chunks[Math.floor(absolute / CHUNK_SIZE)].numbers[absolute % CHUNK_SIZE * 2];
  }

  /** The value at `index`, without creating a sample object. `index` must be in range. */
  valueAt(index: number): number {
    const absolute = this.offset + index;
    return this.chunks[Math.floor(absolute / CHUNK_SIZE)].numbers[absolute % CHUNK_SIZE * 2 + 1];
  }

  /** Samples `start` to `end` as a view sharing this buffer's chunks. */
  range(start: number, end: number): ChannelSampleBuffer {
    const first = Math.max(0, Math.min(this.length, Math.trunc(start)));
    const last = Math.max(first, Math.min(this.length, Math.trunc(end)));
    if (first === 0 && last === this.length) return this;
    if (first === last) return ChannelSampleBuffer.empty;
    const absolute = this.offset + first;
    const chunks = this.chunks.slice(Math.floor(absolute / CHUNK_SIZE), Math.ceil((this.offset + last) / CHUNK_SIZE));
    return new ChannelSampleBuffer(chunks, absolute % CHUNK_SIZE, last - first, this.timeOrdered);
  }

  *[Symbol.iterator](): Iterator<ChannelSample> {
    const end = this.offset + this.length;
    for (let index = 0, item = this.offset; index * CHUNK_SIZE < end; index += 1, item = 0) {
      const chunk = this.chunks[index];
      for (const stop = Math.min(CHUNK_SIZE, end - index * CHUNK_SIZE); item < stop; item += 1) {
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
      chunks[chunks.length - 1] = { ...last, numbers: last.numbers.slice(0, remainder * 2), filled: remainder,
        identityIndices: last.identityIndices?.slice(0, remainder) ?? null };
    }
    return new ChannelSampleBuffer(chunks, this.offset, retained, this.timeOrdered);
  }

  /** Appends interleaved timestamp/value pairs without creating sample objects. */
  appendNumeric(identity: SampleIdentity, numbers: Float64Array): ChannelSampleBuffer {
    if (numbers.length % 2) throw new Error('Expected timestamp/value pairs');
    if (!numbers.length) return this;
    const last = this.chunks.at(-1);
    const lastLength = last ? this.lastChunkLength() : CHUNK_SIZE;
    const partial = last && lastLength < CHUNK_SIZE ? last : null;
    if (partial && (partial.identities.length !== 1 || !sameIdentity(partial.identities[0], identity))) {
      // Finish a partial chunk of another identity with per-sample identity indices.
      const fill = Math.min(numbers.length, (CHUNK_SIZE - lastLength) * 2);
      return this.append(numericSamples(identity, numbers.subarray(0, fill)))
        .appendNumeric(identity, numbers.subarray(fill));
    }
    const chunks = [...this.chunks];
    let chunkBytes = this.chunkBytes;
    let consumed = 0;
    if (partial) {
      const count = Math.min(CHUNK_SIZE - lastLength, numbers.length / 2);
      let tail = partial;
      // Another buffer already wrote past this one, or the chunk is out of room: copy it.
      if (partial.filled !== lastLength || partial.numbers.length < (lastLength + count) * 2) {
        tail = numericChunk(identity, chunkCapacity(lastLength + count), partial.numbers.subarray(0, lastLength * 2));
        chunks[chunks.length - 1] = tail;
        chunkBytes += tail.estimatedBytes - partial.estimatedBytes;
      }
      tail.numbers.set(numbers.subarray(0, count * 2), lastLength * 2);
      tail.filled = lastLength + count;
      consumed = count * 2;
    }
    while (consumed < numbers.length) {
      const count = Math.min(CHUNK_SIZE, (numbers.length - consumed) / 2);
      const chunk = numericChunk(identity, chunkCapacity(count));
      chunk.numbers.set(numbers.subarray(consumed, consumed + count * 2));
      chunk.filled = count;
      chunks.push(chunk);
      chunkBytes += chunk.estimatedBytes;
      consumed += count * 2;
    }
    let ordered = this.timeOrdered, previous = this.length ? this.timeAt(this.length - 1) : -Infinity;
    for (let index = 0; index < numbers.length; index += 2) {
      const time = numbers[index];
      if (!Number.isFinite(time) || time < previous) ordered = false;
      previous = time;
    }
    return new ChannelSampleBuffer(chunks, this.offset, this.length + numbers.length / 2, ordered, chunkBytes);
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
