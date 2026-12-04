import { RawFrameBuffer, rawTrafficSince } from '@src/data/RawFrameBuffer';
import type { RawFrameEvent } from '@src/models/session';
import { describe, expect, it, vi } from 'vitest';

const frame = (i: number): RawFrameEvent => ({
  sessionId: 's', frameId: String(i), timestampMs: i, direction: i % 2 ? 'tx' : 'rx',
  sizeBytes: 1, textPreview: 'a', hexPreview: '61', truncated: false,
});

describe('raw frame history', () => {
  it('reuses completed blocks across appends, filtering and rolling eviction', () => {
    const original = RawFrameBuffer.empty.append(Array.from({ length: 4096 }, (_, i) => frame(i)));
    const predicate = vi.fn((item: RawFrameEvent) => item.direction === 'rx');
    const rx = RawFrameBuffer.select(predicate);
    const paused = rx(original);
    predicate.mockClear();
    const next = original.append([frame(4096), frame(4097)]);
    const current = rx(next);
    expect(predicate).toHaveBeenCalledTimes(2);
    expect(current.at(-1)?.frameId).toBe('4096');
    expect(paused.at(-1)?.frameId).toBe('4094');
    expect(next.retainLast(1225).at(0)?.frameId).toBe('2873');
    expect(original.at(0)?.frameId).toBe('0');
    const evicted = next.releaseOldest(1);
    expect(evicted.estimatedBytes).toBeLessThan(next.estimatedBytes);
    expect(evicted.at(0)?.frameId).toBe('1024');
    expect(rawTrafficSince(rx(evicted), 4084)).toEqual({ latestRxMs: 4096, packets: 7, bytes: 7 });
  });
});
