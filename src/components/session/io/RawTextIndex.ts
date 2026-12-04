import { RowHeightIndex } from '../../../data/RowHeightIndex';
import type { RawFrameBuffer } from '../../../data/RawFrameBuffer';
import type { RawFrameEvent } from '../../../models/session';

export type FrameSeries = RawFrameBuffer | readonly RawFrameEvent[];

export interface TextDisplayRow {
  key: string;
  frame: RawFrameEvent;
  showMetadata: boolean;
  sizeBytes: number;
  parts: { frame: RawFrameEvent; text: string; }[];
}

interface Segment {
  frame: RawFrameEvent;
  order: number;
  key: string;
  text: string;
  endChars: number;
  endBytes: number;
}
interface Line {
  segments: (Segment | undefined)[];
  head: number;
  skippedChars: number;
  skippedBytes: number;
  closed: boolean;
}

const codepoints = new WeakMap<Segment, string[]>();
function characters(segment: Segment): string[] {
  let chars = codepoints.get(segment);
  if (!chars) {
    chars = Array.from(segment.text);
    codepoints.set(segment, chars);
  }
  return chars;
}
function countCharacters(value: string): number {
  let count = 0;
  for (const char of value) { if (char) count++; }
  return count;
}
function sameSource(a: RawFrameEvent, b: RawFrameEvent): boolean {
  return a.peerId === b.peerId && a.peerAddr === b.peerAddr;
}

/** Memoized text layout. Completed frames are parsed once; only visible rows become strings. */
export class RawTextIndex {
  private frames: FrameSeries = [];
  private orderByFrame = new WeakMap<RawFrameEvent, number>();
  private order = 0;
  private lines: (Line | undefined)[] = [];
  private head = 0;
  private heights = new RowHeightIndex();
  private width = 80;
  private timeout: number | null = null;

  private rowCount(line: Line): number {
    return Math.max(1, Math.ceil((line.segments.at(-1)!.endChars - line.skippedChars) / this.width));
  }

  update(frames: FrameSeries, width: number, timeout: number | null): void {
    let retained = 0;
    if (frames.length && this.frames.length) {
      const firstOrder = this.orderByFrame.get(frames.at(0)!);
      if (firstOrder !== undefined) {
        const count = this.order - firstOrder + 1;
        if (count <= this.frames.length && frames.at(count - 1) === this.frames.at(-1)) retained = count;
      }
    }
    if (timeout !== this.timeout || (frames !== this.frames && !retained)) {
      this.lines = [];
      this.head = 0;
      this.heights = new RowHeightIndex();
      this.orderByFrame = new WeakMap();
      retained = 0;
    }
    this.timeout = timeout;
    if (width !== this.width) {
      this.width = Math.max(1, width);
      for (let i = this.head; i < this.lines.length; i++) this.heights.set(i, this.rowCount(this.lines[i]!));
    }
    if (frames === this.frames && retained) return;
    this.frames = frames;
    if (retained) this.trimBefore(this.orderByFrame.get(frames.at(0)!)!);
    for (let i = retained; i < frames.length; i++) this.append(frames.at(i)!);
  }

  private append(frame: RawFrameEvent): void {
    const order = ++this.order;
    this.orderByFrame.set(frame, order);
    const parts = (frame.textPreview ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const weight = parts.reduce((sum, text, i) => sum + text.length + Number(i < parts.length - 1), 0);
    let allocated = 0;
    for (let part = 0; part < parts.length; part++) {
      const last = part === parts.length - 1;
      const size = last ? frame.sizeBytes - allocated : weight ? Math.floor(frame.sizeBytes * (parts[part].length + 1) / weight) : 0;
      allocated += size;
      const text = parts[part].replace(/\t/g, '    ');
      let line = this.lines.at(-1);
      const previousFrame = line?.segments.at(-1)?.frame;
      if (line && !line.closed && previousFrame && (!sameSource(previousFrame, frame)
        || (this.timeout !== null && frame.timestampMs - previousFrame.timestampMs >= this.timeout))) line.closed = true;
      if ((!line || line.closed) && (text.length || !last)) {
        line = { segments: [], head: 0, skippedChars: 0, skippedBytes: 0, closed: false };
        this.lines.push(line);
        this.heights.append(0);
      }
      if (!line || line.closed) continue;
      const previous = line.segments.at(-1);
      line.segments.push({
        frame, order, key: `${frame.frameId}:${part}`, text,
        endChars: (previous?.endChars ?? 0) + countCharacters(text), endBytes: (previous?.endBytes ?? 0) + size
      });
      if (!last) line.closed = true;
      this.heights.set(this.lines.length - 1, this.rowCount(line));
    }
  }

  private trimBefore(order: number): void {
    while (this.head < this.lines.length) {
      const line = this.lines[this.head]!;
      if (line.segments.at(-1)!.order >= order) break;
      this.lines[this.head] = undefined;
      this.heights.set(this.head++, 0);
    }
    const first = this.lines[this.head];
    if (first) {
      while (first.head < first.segments.length && first.segments[first.head]!.order < order) {
        const segment = first.segments[first.head]!;
        first.skippedChars = segment.endChars;
        first.skippedBytes = segment.endBytes;
        first.segments[first.head++] = undefined;
      }
      if (first.head > 128 && first.head * 2 > first.segments.length) {
        first.segments = first.segments.slice(first.head);
        first.head = 0;
      }
      this.heights.set(this.head, this.rowCount(first));
    }
    if (this.head > 128 && this.head * 2 > this.lines.length) {
      this.lines = this.lines.slice(this.head);
      this.head = 0;
      this.heights = new RowHeightIndex();
      for (const line of this.lines) this.heights.append(this.rowCount(line!));
    }
  }

  get length(): number { return this.heights.total; }

  rows(start: number, end: number): TextDisplayRow[] {
    const rows: TextDisplayRow[] = [];
    let row = Math.max(0, start);
    while (row < Math.min(this.length, end)) {
      const index = this.heights.indexAt(row);
      const line = this.lines[index]!;
      const within = row - this.heights.offset(index);
      const from = line.skippedChars + within * this.width;
      const to = from + this.width;
      let low = line.head;
      let high = line.segments.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (line.segments[mid]!.endChars <= from) low = mid + 1;
        else high = mid;
      }
      const parts: TextDisplayRow['parts'] = [];
      for (let i = low; i < line.segments.length; i++) {
        const segment = line.segments[i]!;
        const chars = characters(segment);
        const begin = segment.endChars - chars.length;
        if (begin >= to) break;
        const part = chars.slice(Math.max(0, from - begin), Math.min(chars.length, to - begin)).join('');
        if (part) parts.push({ frame: segment.frame, text: part });
      }
      const first = line.segments[line.head]!;
      rows.push({
        key: `${first.key}:${within}`, frame: first.frame, showMetadata: within === 0,
        sizeBytes: line.segments.at(-1)!.endBytes - line.skippedBytes, parts
      });
      row++;
    }
    return rows;
  }
}
