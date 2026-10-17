import { RawTextIndex } from '@src/components/session/io/RawTextIndex';
import type { RawFrameEvent } from '@src/models/session';
import { bench, describe, expect } from 'vitest';

const frame = (index: number): RawFrameEvent => ({
  sessionId: 'bench', frameId: String(index), timestampMs: index, direction: 'rx',
  sizeBytes: 120, textPreview: `${'Telemetry payload '.repeat(6)}\n`, hexPreview: '', truncated: false,
});
const frames = Array.from({ length: 10000 }, (_, index) => frame(index));
const next = [...frames.slice(64), ...Array.from({ length: 64 }, (_, index) => frame(10000 + index))];
const width = 80;
const visibleRows = 40;

// The old full-history work is kept only as a benchmark comparison.
function fullTextLayout(history: RawFrameEvent[]) {
  const rows: string[] = [];
  for (const line of history.map(item => item.textPreview ?? '').join('').split('\n').slice(0, -1)) {
    const chars = Array.from(line.replace(/\t/g, '    '));
    for (let i = 0; i < chars.length; i += width) rows.push(chars.slice(i, i + width).join(''));
  }
  return rows.slice(-visibleRows);
}

describe('I/O text: append 64 frames to a rolling 10,000-frame history', () => {
  const index = new RawTextIndex();
  const options = { time: 1000, iterations: 3, warmupTime: 100, warmupIterations: 1 };
  index.update(frames, width, null);
  index.update(next, width, null);
  expect(index.rows(index.length - visibleRows, index.length).map(row => row.parts.map(part => part.text).join(''))).toEqual(fullTextLayout(next));
  let oldHistory = next;
  let newHistory = next;
  let sequence = 10064;
  const advance = (history: RawFrameEvent[]) => [
    ...history.slice(64), ...Array.from({ length: 64 }, () => frame(sequence++)),
  ];
  bench('full history join, split and wrap', () => {
    oldHistory = advance(oldHistory);
    fullTextLayout(oldHistory);
  }, options);
  bench('incremental append and visible rows', () => {
    newHistory = advance(newHistory);
    index.update(newHistory, width, null);
    index.rows(index.length - visibleRows, index.length);
  }, {
    ...options, teardown: () => {
      expect(index.rows(index.length - 1, index.length)[0].frame).toBe(newHistory.at(-1));
    }
  });
});
