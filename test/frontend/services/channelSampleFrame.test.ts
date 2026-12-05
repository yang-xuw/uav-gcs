import { decodeChannelSampleFrame } from '@src/services/channelSampleFrame';
import { describe, expect, it } from 'vitest';
import { channelSampleFrames } from '../fixtures/sessionContracts.generated';

const frameBuffer = (index: number) => new Uint8Array(channelSampleFrames[index]).buffer;

describe('native channel sample frames', () => {
  it('decodes Rust-encoded identities, 64-bit IDs and exact Float64 pairs', () => {
    const event = decodeChannelSampleFrame(frameBuffer(0));
    expect(event).toMatchObject({ sessionId: 's', generation: 2, name: 'session-channel-samples' });
    expect(event.payload.map(({ numbers, ...identity }) => ({ ...identity, numbers: [...numbers] }))).toEqual([
      { sessionId: 's', peerId: 'p', peerAddr: '127.0.0.1:1', channelKey: 'v', numbers: [1.125, 1.25] },
      { sessionId: 's', peerId: 'p', peerAddr: '127.0.0.1:1', channelKey: 'peer:p:温度', numbers: [1000.001, -0, 1000.002, 5e-324] },
    ]);
    expect(Object.is(event.payload[1].numbers[1], -0)).toBe(true);

    const direct = decodeChannelSampleFrame(frameBuffer(1));
    expect(direct.deliveryId).toBe(2 ** 32);
    expect(direct.payload).toEqual([{ sessionId: 's', channelKey: 'v', numbers: new Float64Array([2, 3.5]) }]);
    expect('peerId' in direct.payload[0]).toBe(false);
  });

  it('rejects frames that are not sample frames or have an inconsistent data section', () => {
    const frame = new Uint8Array(channelSampleFrames[1]);
    expect(() => decodeChannelSampleFrame(new ArrayBuffer(8))).toThrow('Not a channel sample frame');
    expect(() => decodeChannelSampleFrame(frame.slice(0, frame.length - 8).buffer)).toThrow('invalid data section');
    const misaligned = frame.slice();
    new DataView(misaligned.buffer).setUint32(4, 52, true);
    expect(() => decodeChannelSampleFrame(misaligned.buffer)).toThrow('invalid data section');
  });
});
