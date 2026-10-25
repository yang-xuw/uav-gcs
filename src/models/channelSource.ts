import type { ChannelDescriptor } from './session';
import type { VehicleAddress } from './mavlink/vehicle';

export function mavlinkChannelSource(channel: ChannelDescriptor): VehicleAddress | null {
  const tag = channel.tags?.find(value => value.startsWith('mavlink-source:'));
  const match = tag?.match(/^mavlink-source:(\d+)\/(\d+)$/);
  if (!match) return null;
  const systemId = Number(match[1]), componentId = Number(match[2]);
  if (systemId < 1 || systemId > 255 || componentId < 1 || componentId > 255) return null;
  return { systemId, componentId, peerId: channel.peerId, peerAddr: channel.peerAddr };
}

export function channelMessageIdentity(channel: ChannelDescriptor): string | undefined {
  const name = channel.sourceMessageName;
  const source = mavlinkChannelSource(channel);
  if (!name || !source) return name;
  return `${source.peerId ? `peer:${source.peerId}:` : ''}${name}/${source.systemId}/${source.componentId}`;
}
