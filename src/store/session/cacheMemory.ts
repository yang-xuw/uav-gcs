import type { RawFrameEvent } from '../../models/session';
import { appendBounded } from './buffers';

const estimates = new WeakMap<object, number>();

/** Conservative retained-data estimate, not a browser/process RSS measurement. */
export function estimatedBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2;
  if (value === null || value === undefined) return 8;
  if (typeof value !== 'object') return 8;
  const known = estimates.get(value);
  if (known !== undefined) return known;
  const bytes = Array.isArray(value)
    ? 32 + value.reduce((sum, item) => sum + 8 + estimatedBytes(item), 0)
    : 64 + Object.entries(value).reduce((sum, [key, item]) => sum + 16 + key.length * 2 + estimatedBytes(item), 0);
  estimates.set(value, bytes);
  return bytes;
}

export function appendRawHistory(current: RawFrameEvent[], incoming: RawFrameEvent[], limit: number): RawFrameEvent[] {
  const next = appendBounded(current, incoming, limit);
  const dropped = Math.max(0, current.length + incoming.length - limit);
  const oldDropped = Math.min(dropped, current.length);
  let bytes = estimatedBytes(current);
  for (let i = 0; i < oldDropped; i++) bytes -= 8 + estimatedBytes(current[i]);
  for (let i = Math.max(0, dropped - current.length); i < incoming.length; i++) bytes += 8 + estimatedBytes(incoming[i]);
  estimates.set(next, bytes);
  return next;
}

export function trimRawHistory(frames: RawFrameEvent[], byteCount: number): { frames: RawFrameEvent[]; freed: number; } {
  let freed = 0;
  let dropped = 0;
  while (dropped < frames.length && freed < byteCount) freed += 8 + estimatedBytes(frames[dropped++]);
  if (!dropped) return { frames, freed: 0 };
  const next = frames.slice(dropped);
  estimates.set(next, estimatedBytes(frames) - freed);
  return { frames: next, freed };
}
