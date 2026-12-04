import type { RawFrameEvent } from '../models/session';
import { RecordBuffer } from './RecordBuffer';

type Block = readonly RawFrameEvent[];
export type RawFrameBuffer = RecordBuffer<RawFrameEvent>;
export const RawFrameBuffer = {
  empty: RecordBuffer.empty<RawFrameEvent>(),
  select: RecordBuffer.select<RawFrameEvent>,
};

export function rawTrafficSince(buffer: RawFrameBuffer, startMs: number) {
  let latestRxMs = 0;
  let bytes = 0;
  let packets = 0;
  for (const block of buffer.blocks) {
    const stats = blockTraffic(block);
    latestRxMs = Math.max(latestRxMs, stats.last);
    if (stats.last < startMs) continue;
    if (stats.first >= startMs) {
      bytes += stats.bytes;
      packets += block.length;
    } else {
      for (const frame of block) {
        if (frame.timestampMs >= startMs) {
          bytes += frame.sizeBytes;
          packets++;
        }
      }
    }
  }
  return { latestRxMs, bytes, packets };
}

interface Traffic { first: number; last: number; bytes: number; }
const traffic = new WeakMap<Block, Traffic>();
function blockTraffic(block: Block): Traffic {
  const cached = traffic.get(block);
  if (cached) return cached;
  const stats = { first: Infinity, last: -Infinity, bytes: 0 };
  for (const frame of block) {
    stats.first = Math.min(stats.first, frame.timestampMs);
    stats.last = Math.max(stats.last, frame.timestampMs);
    stats.bytes += frame.sizeBytes;
  }
  traffic.set(block, stats);
  return stats;
}
