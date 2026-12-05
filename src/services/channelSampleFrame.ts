import type { ChannelSampleBatch } from '../models/session';
import type { SessionEvent } from '../models/sessionEvents';

// Layout: src-tauri/src/session/sample_frame.rs.
const MAGIC = 'UGNS';
const FIXED_HEADER_BYTES = 28;
const ABSENT_STRING = 0xffff_ffff;
const PAIR_BYTES = 16;
const utf8 = new TextDecoder('utf-8', { fatal: true });
// Float64Array uses the platform byte order; native frames are little-endian.
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export type ChannelSampleEvent = Extract<SessionEvent, { name: 'session-channel-samples'; }>;

class FrameReader {
  private readonly frame: ArrayBuffer;
  private readonly view: DataView;
  cursor = FIXED_HEADER_BYTES;

  constructor(frame: ArrayBuffer) {
    this.frame = frame;
    this.view = new DataView(frame);
  }

  u32(): number {
    const value = this.view.getUint32(this.cursor, true);
    this.cursor += 4;
    return value;
  }

  string(): string | undefined {
    const length = this.u32();
    if (length === ABSENT_STRING) return undefined;
    if (this.cursor + length > this.frame.byteLength) throw new Error('Channel sample frame string is truncated');
    const value = utf8.decode(new Uint8Array(this.frame, this.cursor, length));
    this.cursor += length;
    return value;
  }
}

/**
 * Decodes a native `session-channel-samples` frame. Each batch views the frame's
 * numeric data; the store copies it into its own sample chunks.
 */
export function decodeChannelSampleFrame(frame: ArrayBuffer): ChannelSampleEvent {
  if (!LITTLE_ENDIAN) throw new Error('Channel sample frames require a little-endian platform');
  const view = new DataView(frame);
  const magic = frame.byteLength >= FIXED_HEADER_BYTES
    ? String.fromCharCode(...new Uint8Array(frame, 0, 4)) : '';
  if (magic !== MAGIC) throw new Error('Not a channel sample frame');

  const dataOffset = view.getUint32(4, true);
  const generation = Number(view.getBigUint64(8, true));
  const deliveryId = Number(view.getBigUint64(16, true));
  const channelCount = view.getUint32(24, true);
  const reader = new FrameReader(frame);
  const sessionId = reader.string();
  if (sessionId === undefined) throw new Error('Channel sample frame has no session');
  const peerId = reader.string();
  const peerAddr = reader.string();
  const channels: { channelKey: string; count: number; }[] = [];
  for (let index = 0; index < channelCount; index += 1) {
    const channelKey = reader.string();
    if (channelKey === undefined) throw new Error('Channel sample frame has an unnamed channel');
    channels.push({ channelKey, count: reader.u32() });
  }
  const sampleCount = channels.reduce((total, channel) => total + channel.count, 0);
  if (dataOffset % 8 !== 0 || dataOffset < reader.cursor || dataOffset + sampleCount * PAIR_BYTES !== frame.byteLength) {
    throw new Error('Channel sample frame has an invalid data section');
  }

  let offset = dataOffset;
  const payload = channels.map(({ channelKey, count }): ChannelSampleBatch => {
    const numbers = new Float64Array(frame, offset, count * 2);
    offset += count * PAIR_BYTES;
    return {
      sessionId,
      ...(peerId === undefined ? {} : { peerId }),
      ...(peerAddr === undefined ? {} : { peerAddr }),
      channelKey,
      numbers,
    };
  });
  return { sessionId, generation, deliveryId, name: 'session-channel-samples', payload };
}
