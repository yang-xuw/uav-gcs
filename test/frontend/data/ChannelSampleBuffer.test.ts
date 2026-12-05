import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { describe, expect, it } from 'vitest';

const samples = (start: number, count: number) => Array.from({ length: count }, (_, index) => ({ sessionId: 's', channelKey: 'v', timestampMs: start + index, value: start + index }));

describe('channel sample history', () => {
  it('transfers numeric ranges and replaces derived suffixes across retained chunk boundaries', () => {
    const identity = { sessionId: 's', channelKey: 'v' };
    const original = ChannelSampleBuffer.from(samples(0, 3500)).retainLast(2500);
    expect([...original.copyNumericRange(20, 1040)]).toEqual(samples(1020, 1020).flatMap(sample => [sample.timestampMs, sample.value]));
    const replacement = new Float64Array(samples(2200, 1200).flatMap(sample => [sample.timestampMs, sample.value * 2]));
    const updated = original.takeFirst(1200).appendNumeric(identity, replacement);
    expect(updated.toArray()).toEqual([...samples(1000, 1200), ...samples(2200, 1200).map(sample => ({ ...sample, value: sample.value * 2 }))]);
    expect([...updated]).toEqual(updated.toArray());
    expect(original.toArray()).toEqual(samples(1000, 2500));
    expect(updated.timeOrdered).toBe(true);
  });
  it('continues a partial chunk from another identity when numeric appends change peers', () => {
    const peer = { sessionId: 's', channelKey: 'v', peerId: 'a', peerAddr: '10.0.0.2:1' };
    const pairs = (start: number, count: number) => new Float64Array(samples(start, count).flatMap(sample => [sample.timestampMs, sample.value]));
    const first = ChannelSampleBuffer.empty.appendNumeric(peer, pairs(0, 1000));
    const mixed = first.appendNumeric({ sessionId: 's', channelKey: 'v' }, pairs(1000, 1100));
    expect(mixed.toArray()).toEqual([...samples(0, 1000).map(sample => ({ ...sample, ...peer })), ...samples(1000, 1100)]);
    expect(first.length).toBe(1000);
    expect(mixed.appendNumeric({ sessionId: 's', channelKey: 'v' }, pairs(2100, 10)).at(-1)).toEqual(samples(2109, 1)[0]);
  });
  it('stores double precision samples compactly while preserving source and peer identities', () => {
    const input = Array.from({ length: 2500 }, (_, i) => ({
      sessionId: 's', channelKey: 'hlog.imu.acceleration.x', timestampMs: 1_700_000_000_000 + i / 8,
      value: i === 0 ? -0 : Math.PI * i,
      ...(i % 3 === 0 ? { peerId: 'a', peerAddr: '192.168.0.2:1234' } : i % 3 === 1 ? { peerId: 'b' } : {}),
    }));
    const first = ChannelSampleBuffer.from(input.slice(0, 1800));
    const buffer = first.append(input.slice(1800));
    expect(buffer.toArray()).toEqual(input);
    expect(buffer.retainLast(700).toArray()).toEqual(input.slice(-700));
    expect(first.toArray()).toEqual(input.slice(0, 1800));
    expect(buffer.estimatedBytes).toBeLessThan(2500 * 24);
    expect(buffer.retainLast(700).estimatedBytes).toBeLessThan(buffer.estimatedBytes);
  });
  it('retains exact samples across chunk boundaries without mutating an earlier snapshot', () => {
    const original = ChannelSampleBuffer.from(samples(0, 1800));
    const appended = original.append(samples(1800, 1000));
    expect(appended.length).toBe(2800);
    expect(appended.at(0)?.timestampMs).toBe(0);
    const updated = appended.retainLast(2000);
    expect(original.toArray()).toEqual(samples(0, 1800));
    expect(updated.toArray()).toEqual(samples(800, 2000));
    expect([...updated]).toEqual(updated.toArray());
    expect(updated.at(0)?.timestampMs).toBe(800);
    expect(updated.at(-1)?.timestampMs).toBe(2799);
  });

  it('keeps the newest samples through repeated wraps and a reduced retention limit', () => {
    let buffer = ChannelSampleBuffer.empty;
    for (let index = 0; index < 100; index += 1) buffer = buffer.append(samples(index * 73, 73)).retainLast(2050);
    expect(buffer.toArray()).toEqual(samples(5250, 2050));
    expect(buffer.retainLast(1050).toArray()).toEqual(samples(6250, 1050));
    expect(buffer.slice(-3)).toEqual(samples(7297, 3));
    expect(buffer.some(sample => sample.value === 5250)).toBe(true);
  });

  it('handles an incoming batch larger than the complete retention window', () => {
    const buffer = ChannelSampleBuffer.from(samples(0, 100)).append(samples(100, 3000)).retainLast(1000);
    expect(buffer.toArray()).toEqual(samples(2100, 1000));
    expect(buffer.at(1000)).toBeUndefined();
    expect(buffer.retainLast(0)).toBe(ChannelSampleBuffer.empty);
  });
  it('fills spare tail capacity in place without changing earlier or sibling snapshots', () => {
    const identity = { sessionId: 's', channelKey: 'v' };
    const pairs = (start: number, count: number, scale = 1) =>
      new Float64Array(samples(start, count).flatMap(sample => [sample.timestampMs, sample.value * scale]));
    const base = ChannelSampleBuffer.empty.appendNumeric(identity, pairs(0, 10));
    const longer = base.appendNumeric(identity, pairs(10, 20));
    // `base` no longer ends at the written frontier, so its own append copies the tail.
    const sibling = base.appendNumeric(identity, pairs(10, 5, -1));
    const grown = longer.appendNumeric(identity, pairs(30, 2000));

    expect(base.toArray()).toEqual(samples(0, 10));
    expect(longer.toArray()).toEqual(samples(0, 30));
    expect(sibling.toArray()).toEqual([...samples(0, 10), ...samples(10, 5).map(sample => ({ ...sample, value: -sample.value }))]);
    expect(grown.toArray()).toEqual(samples(0, 2030));
    expect([...grown]).toEqual(grown.toArray());
    expect([...grown.copyNumericRange(1020, 1030)]).toEqual(samples(1020, 10).flatMap(sample => [sample.timestampMs, sample.value]));
    expect(grown.timeAt(2029)).toBe(2029);
    expect(grown.valueAt(1024)).toBe(1024);
    // Spare capacity is part of the retained-memory estimate.
    expect(base.estimatedBytes).toBeGreaterThan(10 * 16);
    expect(grown.estimatedBytes).toBeGreaterThanOrEqual(longer.estimatedBytes);
  });
  it('shares chunks for numeric range views and copies a view tail before appending', () => {
    const identity = { sessionId: 's', channelKey: 'v' };
    const buffer = ChannelSampleBuffer.from(samples(0, 3000)).retainLast(2900);
    const view = buffer.range(1000, 1500);
    expect(view.toArray()).toEqual(samples(1100, 500));
    expect([...view]).toEqual(samples(1100, 500));
    expect(view.timeAt(0)).toBe(1100);
    expect(view.at(-1)?.timestampMs).toBe(1599);
    expect(buffer.range(0, buffer.length)).toBe(buffer);
    expect(buffer.range(5, 5)).toBe(ChannelSampleBuffer.empty);

    const appended = view.appendNumeric(identity, new Float64Array([1600, -1]));
    expect(appended.at(-1)).toEqual({ ...identity, timestampMs: 1600, value: -1 });
    expect(buffer.at(500)).toEqual(samples(600, 1)[0]);
    expect(buffer.toArray()).toEqual(samples(100, 2900));
  });
});
