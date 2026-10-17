import { RawTextIndex, type TextDisplayRow } from '@src/components/session/io/RawTextIndex';
import type { RawFrameEvent } from '@src/models/session';
import { describe, expect, it, vi } from 'vitest';

const frame = (id: number, text: string, peerId = 'a'): RawFrameEvent => ({
  sessionId: 's', frameId: String(id), timestampMs: id * 10, direction: 'rx', sizeBytes: text.length,
  hexPreview: '', textPreview: text, peerId, truncated: false,
});
const rowText = (row: TextDisplayRow) => row.parts.map(part => part.text).join('');

describe('incremental I/O text layout', () => {
  it('joins partial lines, expands tabs, wraps Unicode and preserves metadata', () => {
    const index = new RawTextIndex();
    const frames = [frame(1, 'a🚀'), frame(2, '\tb\r\nend')];
    index.update(frames, 4, null);
    expect(index.rows(0, 10).map(rowText)).toEqual(['a🚀  ', '  b', 'end']);
    expect(index.rows(0, 1)[0].parts.map(part => part.frame.frameId)).toEqual(['1', '2']);
    expect(index.rows(0, 3).map(row => row.showMetadata)).toEqual([true, false, true]);
    expect(index.rows(0, 1)[0].frame.frameId).toBe('1');
  });

  it('retains only the surviving prefix of an unfinished logical line when old frames leave the buffer', () => {
    const index = new RawTextIndex();
    const a = frame(1, 'old');
    const b = frame(2, 'keep');
    index.update([a, b], 80, null);
    index.update([b, frame(3, 'new\n')], 80, null);
    expect(index.rows(0, 10).map(rowText)).toEqual(['keepnew']);
    expect(index.rows(0, 1)[0].frame).toBe(b);
  });

  it('breaks lines at peer and timeout boundaries and rebuilds when filters change', () => {
    const index = new RawTextIndex();
    const frames = [frame(1, 'one'), frame(2, 'two', 'b'), frame(100, 'three', 'b')];
    index.update(frames, 80, 50);
    expect(index.rows(0, 5).map(rowText)).toEqual(['one', 'two', 'three']);
    index.update([frames[0], frames[2]], 80, null);
    expect(index.rows(0, 5).map(rowText)).toEqual(['one', 'three']);
    index.update([], 80, null);
    expect(index.length).toBe(0);
  });

  it('does not re-read old text when appending or resizing a 10,000-frame history', () => {
    const read = vi.fn(() => 'payload\n');
    const frames = Array.from({ length: 10000 }, (_, i) => ({ ...frame(i, ''), get textPreview() { return read(); } }));
    const index = new RawTextIndex();
    index.update(frames, 80, null);
    expect(read).toHaveBeenCalledTimes(10000);
    read.mockClear();
    const updated = [...frames.slice(10), ...Array.from({ length: 10 }, (_, i) => frame(10000 + i, 'new\n'))];
    index.update(updated, 80, null);
    index.update(updated, 3, null);
    expect(read).not.toHaveBeenCalled();
    expect(index.rows(index.length - 2, index.length).map(rowText)).toEqual(['new', 'new']);
    expect(index.rows(0, 1)[0].frame.frameId).toBe('10');
  });

  it('compacts repeated rolling windows with both terminated and unterminated lines', () => {
    for (const suffix of ['', '\n']) {
      const index = new RawTextIndex();
      let frames: RawFrameEvent[] = [];
      for (let i = 0; i < 3000; i += 25) {
        frames = [...frames, ...Array.from({ length: 25 }, (_, j) => frame(i + j, `x${suffix}`))].slice(-200);
        index.update(frames, 40, null);
        expect(index.length).toBe(suffix ? frames.length : Math.ceil(frames.length / 40));
        expect(index.rows(0, 1)[0].frame).toBe(frames[0]);
      }
      expect(index.rows(0, index.length).map(rowText).join('')).toBe('x'.repeat(200));
    }
  });
});
