import type { DerivedChannel } from '../../../models/plot';
import { compileExpression } from './expression';

export const derivedKey = (id: string) => `$derived/${id}`;
export interface SourcePatch { key: string; start: number; numbers: Float64Array }
export interface DerivedResult { key: string; start: number; numbers: Float64Array; error?: string }

class NumericSource {
  data = new Float64Array(0);
  length = 0;
  version = 0;
  changedAt = -Infinity;
  gapMs = 500;
  time(index: number) { return this.data[index * 2]; }
  value(index: number) { return this.data[index * 2 + 1]; }
  patch(start: number, numbers: Float64Array) {
    if (start < 0 || start > this.length || numbers.length % 2) throw new Error('Invalid numeric source update');
    this.changedAt = start ? this.time(start - 1) : -Infinity;
    const required = start * 2 + numbers.length;
    if (required > this.data.length || (start === 0 && required < this.data.length / 4)) {
      const next = new Float64Array(required > this.data.length ? Math.max(required, this.data.length * 2) : required);
      next.set(this.data.subarray(0, Math.min(start * 2, next.length))); this.data = next;
    }
    this.data.set(numbers, start * 2); this.length = required / 2; this.version++;
    const intervals: number[] = [];
    for (let i = 1; i < this.length && intervals.length < 64; i++) {
      const delta = this.time(i) - this.time(i - 1);
      if (delta > 0) intervals.push(delta);
    }
    intervals.sort((a, b) => a - b);
    const gap = Math.max(500, (intervals[Math.floor(intervals.length / 2)] ?? 100) * 5);
    if (gap !== this.gapMs) this.changedAt = -Infinity;
    this.gapMs = gap;
  }
  lowerBound(time: number) {
    let low = 0, high = this.length;
    while (low < high) { const mid = (low + high) >>> 1; if (this.time(mid) < time) low = mid + 1; else high = mid; }
    return low;
  }
}

function sampler(source: NumericSource, time: number, previous: boolean) {
  let cursor = Math.max(-1, source.lowerBound(time) - 1);
  return (time: number, ordinal: number): number => {
    while (cursor + 1 < source.length && source.time(cursor + 1) <= time) cursor++;
    if (cursor < 0) return NaN;
    const start = source.time(cursor), a = source.value(cursor);
    if (start === time) {
      let first = cursor;
      while (first > 0 && source.time(first - 1) === time) first--;
      return source.value(Math.min(cursor, first + ordinal));
    }
    if (previous) return time - start <= source.gapMs ? a : NaN;
    if (cursor + 1 >= source.length) return NaN;
    const end = source.time(cursor + 1), b = source.value(cursor + 1);
    if (end - start > source.gapMs || !Number.isFinite(a) || !Number.isFinite(b)) return NaN;
    return a + (b - a) * ((time - start) / (end - start));
  };
}

/** Retains worker inputs and recomputes only the suffix affected by incoming data. */
export class DerivedEngine {
  private sources = new Map<string, NumericSource>();
  private results = new Map<string, { signature: string; versions: number[]; length: number }>();

  run(definitions: DerivedChannel[], patches: SourcePatch[]): DerivedResult[] {
    const retained = new Set(definitions.flatMap(definition => definition.inputs.map(input => input.channelKey)));
    for (const key of this.sources.keys()) if (!retained.has(key)) this.sources.delete(key);
    for (const key of this.results.keys()) if (!definitions.some(definition => derivedKey(definition.id) === key)) this.results.delete(key);
    for (const patch of patches) {
      const source = this.sources.get(patch.key) ?? new NumericSource();
      source.patch(patch.start, patch.numbers); this.sources.set(patch.key, source);
    }
    const results: DerivedResult[] = [];
    for (const definition of definitions) {
      const key = derivedKey(definition.id);
      try {
        const evaluate = compileExpression(definition.expression, definition.inputs.map(input => input.alias));
        const sources = definition.inputs.map(input => this.sources.get(input.channelKey));
        if (sources.some(source => !source?.length)) throw new Error('An input has no samples in the selected source.');
        const inputs = sources as NumericSource[], primary = inputs[0];
        const signature = JSON.stringify(definition), old = this.results.get(key);
        const versions = inputs.map(source => source.version);
        const same = old?.signature === signature;
        if (same && versions.every((version, index) => version === old.versions[index])) continue;
        const changedAt = Math.min(...inputs.map((source, index) => same && source.version === old.versions[index] ? Infinity : source.changedAt));
        const start = same ? Math.min(old.length, primary.lowerBound(changedAt)) : 0;
        const numbers = new Float64Array((primary.length - start) * 2);
        const sample = inputs.map(source => sampler(source, primary.time(start), definition.interpolation === 'previous'));
        const values = inputs.map(() => 0);
        let ordinal = 0;
        for (let index = start; index < primary.length; index++) {
          const time = primary.time(index);
          ordinal = index > start && primary.time(index - 1) === time ? ordinal + 1 : 0;
          values[0] = primary.value(index);
          for (let input = 1; input < inputs.length; input++) values[input] = sample[input](time, ordinal);
          const value = values.every(Number.isFinite) ? evaluate(values) : NaN;
          numbers[(index - start) * 2] = time;
          numbers[(index - start) * 2 + 1] = Number.isFinite(value) ? value : NaN;
        }
        this.results.set(key, { signature, versions, length: primary.length });
        results.push({ key, start, numbers });
      } catch (error) {
        this.results.delete(key);
        results.push({ key, start: 0, numbers: new Float64Array(), error: String(error instanceof Error ? error.message : error) });
      }
    }
    return results;
  }
}
