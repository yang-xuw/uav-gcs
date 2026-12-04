import { estimatedBytes } from './estimatedBytes';

const BLOCK_SIZE = 1024;
type Block<T> = readonly T[];

/** Sealed blocks are shared by the live buffer, paused consoles and pending saves. */
export class RecordBuffer<T> implements Iterable<T> {
  static empty<T>(): RecordBuffer<T> { return new RecordBuffer<T>([]); }
  private readonly ends: number[];
  readonly length: number;
  readonly estimatedBytes: number;

  readonly blocks: readonly Block<T>[];

  private constructor(blocks: readonly Block<T>[]) {
    this.blocks = blocks;
    let count = 0;
    this.ends = blocks.map(block => {
      count += block.length;
      return count;
    });
    this.length = count;
    this.estimatedBytes = blocks.reduce((bytes, block) => bytes + 16 + estimatedBytes(block), 96);
  }

  append(records: readonly T[]): RecordBuffer<T> {
    if (!records.length) return this;
    const blocks = [...this.blocks];
    const last = blocks.at(-1);
    let offset = 0;
    if (last && last.length < BLOCK_SIZE) {
      offset = Math.min(BLOCK_SIZE - last.length, records.length);
      blocks[blocks.length - 1] = last.concat(records.slice(0, offset));
    }
    for (; offset < records.length; offset += BLOCK_SIZE) blocks.push(records.slice(offset, offset + BLOCK_SIZE));
    return new RecordBuffer(blocks);
  }

  private blockIndex(index: number): number {
    let lo = 0;
    let hi = this.ends.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this.ends[mid] <= index) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  at(index: number): T | undefined {
    const position = index < 0 ? index + this.length : index;
    if (position < 0 || position >= this.length) return undefined;
    const i = this.blockIndex(position);
    return this.blocks[i][position - (this.ends[i - 1] ?? 0)];
  }

  *[Symbol.iterator]() {
    for (const block of this.blocks) yield* block;
  }

  slice(start: number, end: number): T[] {
    const result: T[] = [];
    for (let i = start; i < Math.min(this.length, end); i++) result.push(this.at(i)!);
    return result;
  }

  find(predicate: (frame: T) => boolean) {
    for (const block of this.blocks) {
      const found = block.find(predicate);
      if (found) return found;
    }
  }

  retainLast(count: number): RecordBuffer<T> {
    if (count >= this.length) return this;
    if (count <= 0) return RecordBuffer.empty<T>();
    const start = this.length - count;
    const i = this.blockIndex(start);
    const blocks = this.blocks.slice(i);
    const skip = start - (this.ends[i - 1] ?? 0);
    if (skip) blocks[0] = blocks[0].slice(skip);
    return new RecordBuffer(blocks);
  }

  releaseOldest(bytes: number): RecordBuffer<T> {
    let i = 0;
    while (i < this.blocks.length && bytes > 0) {
      bytes -= 16 + estimatedBytes(this.blocks[i++]);
    }
    if (!i) return this;
    return i === this.blocks.length ? RecordBuffer.empty<T>() : new RecordBuffer(this.blocks.slice(i));
  }

  /** Each consumer caches its own direction/peer selection on immutable blocks. */
  static select<T>(predicate: (frame: T) => boolean): (buffer: RecordBuffer<T>) => RecordBuffer<T> {
    const matches = new WeakMap<Block<T>, Block<T>>();
    return buffer => {
      const blocks: Block<T>[] = [];
      let count = 0;
      for (const block of buffer.blocks) {
        let selected = matches.get(block);
        if (!selected) {
          selected = block.filter(predicate);
          if (selected.length === block.length) selected = block;
          matches.set(block, selected);
        }
        if (selected.length) blocks.push(selected);
        count += selected.length;
      }
      if (count === buffer.length) return buffer;
      return count ? new RecordBuffer(blocks) : RecordBuffer.empty<T>();
    };
  }
}
