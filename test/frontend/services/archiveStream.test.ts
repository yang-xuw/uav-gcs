import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { archiveChunks } from '@src/services/archiveStream';
import { describe, expect, it, vi } from 'vitest';

describe('incremental archive serialization', () => {
  it('streams immutable sample chunks without flattening buffers', async () => {
    const values = Array.from({ length: 10000 }, (_, i) => ({ sessionId: 's', channelKey: 'v', timestampMs: i, value: i / 7 }));
    const buffer = ChannelSampleBuffer.from(values);
    const flatten = vi.spyOn(buffer, 'toArray');
    const snapshot = { data: { channelSamples: { v: buffer } }, note: '中文 ✈️', optional: undefined };
    const parts: string[] = [];
    for await (const chunk of archiveChunks(snapshot)) {
      expect(chunk.length).toBeLessThanOrEqual(65536);
      parts.push(chunk);
      buffer.append([values[0]], 10000); // A concurrently updated store cannot mutate this snapshot.
    }
    expect(parts.length).toBeGreaterThan(10);
    expect(flatten).not.toHaveBeenCalled();
    expect(JSON.parse(parts.join(''))).toEqual({ data: { channelSamples: { v: values } }, note: '中文 ✈️' });
  });

  it('does not split UTF-16 pairs across separate IPC chunks', async () => {
    const snapshot = { note: `${'a'.repeat(65534)}🚀${'飞'.repeat(70000)}🚀` };
    const parts: string[] = [];
    for await (const chunk of archiveChunks(snapshot)) {
      expect(() => encodeURIComponent(chunk)).not.toThrow();
      parts.push(chunk);
    }
    expect(JSON.parse(parts.join(''))).toEqual(snapshot);
  });
});
