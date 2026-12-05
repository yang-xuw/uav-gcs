import type { ChannelSample, ChannelSampleBatch } from '@src/models/session';

/** Groups samples as a native frame does: one ordered batch per session, peer and channel. */
export function sampleBatches(samples: readonly ChannelSample[]): ChannelSampleBatch[] {
  const batches = new Map<string, { identity: Omit<ChannelSampleBatch, 'numbers'>; numbers: number[]; }>();
  for (const sample of samples) {
    const key = JSON.stringify([sample.sessionId, sample.peerId ?? null, sample.peerAddr ?? null, sample.channelKey]);
    let batch = batches.get(key);
    if (!batch) {
      batch = {
        identity: {
          sessionId: sample.sessionId,
          channelKey: sample.channelKey,
          ...(sample.peerId === undefined ? {} : { peerId: sample.peerId }),
          ...(sample.peerAddr === undefined ? {} : { peerAddr: sample.peerAddr }),
        },
        numbers: [],
      };
      batches.set(key, batch);
    }
    batch.numbers.push(sample.timestampMs, sample.value);
  }
  return [...batches.values()].map(({ identity, numbers }) => ({ ...identity, numbers: Float64Array.from(numbers) }));
}
