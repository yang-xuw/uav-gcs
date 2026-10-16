import { describe, expect, it } from 'vitest';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';

const samples = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({ sessionId: 's', channelKey: 'v', timestampMs: start + index, value: start + index }));

describe('channel sample history', () => {
  it('retains exact samples across chunk boundaries without mutating an earlier snapshot', () => {
    const original = ChannelSampleBuffer.from(samples(0, 1800));
    const updated = original.append(samples(1800, 1000), 2000);
    expect(original.toArray()).toEqual(samples(0, 1800));
    expect(updated.toArray()).toEqual(samples(800, 2000));
    expect([...updated]).toEqual(updated.toArray());
    expect(updated.at(0)?.timestampMs).toBe(800);
    expect(updated.at(-1)?.timestampMs).toBe(2799);
  });

  it('keeps the newest samples through repeated wraps and a reduced retention limit', () => {
    let buffer = ChannelSampleBuffer.empty;
    for (let index = 0; index < 100; index += 1) buffer = buffer.append(samples(index * 73, 73), 2050);
    expect(buffer.toArray()).toEqual(samples(5250, 2050));
    expect(buffer.retainLast(1050).toArray()).toEqual(samples(6250, 1050));
    expect(buffer.slice(-3)).toEqual(samples(7297, 3));
    expect(buffer.some(sample => sample.value === 5250)).toBe(true);
  });

  it('handles an incoming batch larger than the complete retention window', () => {
    const buffer = ChannelSampleBuffer.from(samples(0, 100)).append(samples(100, 3000), 1000);
    expect(buffer.toArray()).toEqual(samples(2100, 1000));
    expect(buffer.at(1000)).toBeUndefined();
    expect(buffer.retainLast(0)).toBe(ChannelSampleBuffer.empty);
  });
});
