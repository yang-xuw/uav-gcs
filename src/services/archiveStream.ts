import { RecordBuffer } from '../data/RecordBuffer';
import { ChannelSampleBuffer } from '../data/ChannelSampleBuffer';

const CHUNK_CHARACTERS = 64 * 1024;
const WORK_SLICE_MS = 8;

function* jsonTokens(value: unknown): Generator<string> {
  if (value instanceof ChannelSampleBuffer || value instanceof RecordBuffer || Array.isArray(value)) {
    yield '[';
    let first = true;
    for (const entry of value) {
      if (!first) yield ',';
      first = false;
      // A snapshot can contain a large parameter array; keep its serialization interruptible.
      if (value instanceof ChannelSampleBuffer || value instanceof RecordBuffer) yield JSON.stringify(entry) ?? 'null';
      else yield* jsonTokens(entry);
    }
    yield ']';
  } else if (value !== null && typeof value === 'object') {
    yield '{';
    let first = true;
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      if (!first) yield ',';
      first = false;
      yield `${JSON.stringify(key)}:`;
      yield* jsonTokens(entry);
    }
    yield '}';
  } else yield JSON.stringify(value) ?? 'null';
}

/** Bounded JSON work with event-loop yields; the immutable snapshot stays consistent. */
export async function* archiveChunks(snapshot: unknown): AsyncGenerator<string> {
  let parts: string[] = [];
  let length = 0;
  let start = performance.now();
  for (const token of jsonTokens(snapshot)) {
    for (let offset = 0; offset < token.length;) {
      let end = Math.min(token.length, offset + CHUNK_CHARACTERS);
      const last = token.charCodeAt(end - 1);
      if (end < token.length && last >= 0xD800 && last <= 0xDBFF) end--;
      const part = token.slice(offset, end);
      offset = end;
      if (length + part.length > CHUNK_CHARACTERS && length) {
        yield parts.join('');
        parts = [];
        length = 0;
      }
      parts.push(part);
      length += part.length;
    }
    if (performance.now() - start >= WORK_SLICE_MS) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
  if (length) yield parts.join('');
}
