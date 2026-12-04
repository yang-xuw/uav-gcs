import { RawFrameBuffer, rawTrafficSince } from '../data/RawFrameBuffer';
import type { MavlinkProtocolStats } from '../store/session/mavlinkStats';

const RX_WINDOW_SECONDS = 5;

export function summarizeLinkHealth(received: RawFrameBuffer, protocolStats: MavlinkProtocolStats | undefined, peerId: string | null, now: number) {
  const { latestRxMs, bytes, packets: frames } = rawTrafficSince(received, now - RX_WINDOW_SECONDS * 1000);
  const sources = Object.values(protocolStats?.sources ?? {}).filter(source => peerId === null || source.peerId === peerId);
  let receivedPackets = 0;
  let missingPackets = 0;
  let sequenceGaps = 0;
  let sequenceResets = 0;
  for (const source of sources) {
    receivedPackets += source.packetCount;
    missingPackets += source.missingPackets;
    sequenceGaps += source.sequenceGaps;
    sequenceResets += source.sequenceResets;
  }
  const total = receivedPackets + missingPackets;
  return {
    windowSeconds: RX_WINDOW_SECONDS, latestRxMs, bytesPerSecond: bytes / RX_WINDOW_SECONDS, packetsPerSecond: frames / RX_WINDOW_SECONDS,
    receivedPackets, missingPackets, sequenceGaps, sequenceResets, lossPercent: total ? missingPackets / total * 100 : 0, sources,
  };
}
