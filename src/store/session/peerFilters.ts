import type { ChannelSampleMap } from '../../data/ChannelSampleBuffer';
import type {
  ChannelDescriptor,
  MavlinkParameterValue,
  RawFrameEvent,
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  RemoteLogEntry,
  SessionLogEntry,
} from '../../models/session';
import type { DecodedMessageGroup } from './types';

export function matchesPeerFilter(
  itemPeerId: string | undefined,
  selectedPeerId: string | null | undefined,
): boolean {
  return !selectedPeerId || itemPeerId === selectedPeerId;
}

export function filterRawFramesByPeer(
  frames: RawFrameEvent[],
  selectedPeerId: string | null | undefined,
): RawFrameEvent[] {
  if (!selectedPeerId) return frames;
  return frames.filter((frame) => matchesPeerFilter(frame.peerId, selectedPeerId));
}

export function filterDecodedGroupsByPeer(
  groups: Record<string, DecodedMessageGroup>,
  selectedPeerId: string | null | undefined,
): Record<string, DecodedMessageGroup> {
  if (!selectedPeerId) return groups;
  return Object.fromEntries(
    Object.entries(groups).filter(([, group]) =>
      matchesPeerFilter(group.lastMessage.peerId, selectedPeerId),
    ),
  );
}

export function filterMavlinkParamsByPeer(
  params: Record<string, MavlinkParameterValue>,
  selectedPeerId: string | null | undefined,
): Record<string, MavlinkParameterValue> {
  if (!selectedPeerId) return params;
  return Object.fromEntries(
    Object.entries(params).filter(([, param]) =>
      matchesPeerFilter(param.peerId, selectedPeerId),
    ),
  );
}

export function filterChannelDescriptorsByPeer(
  descriptors: ChannelDescriptor[],
  selectedPeerId: string | null | undefined,
): ChannelDescriptor[] {
  if (!selectedPeerId) return descriptors;
  return descriptors.filter((descriptor) =>
    matchesPeerFilter(descriptor.peerId, selectedPeerId),
  );
}

export function filterChannelSamplesByPeer(
  sampleMap: ChannelSampleMap,
  selectedPeerId: string | null | undefined,
): ChannelSampleMap {
  if (!selectedPeerId) return sampleMap;

  const next: ChannelSampleMap = {};
  for (const [channelKey, samples] of Object.entries(sampleMap)) {
    // Channel keys are scoped to one peer by the backend event boundary.
    if (samples.length > 0 && matchesPeerFilter(samples.at(0)?.peerId, selectedPeerId)) {
      next[channelKey] = samples;
    }
  }
  return next;
}

export function filterLogsByPeer(
  logs: SessionLogEntry[],
  selectedPeerId: string | null | undefined,
): SessionLogEntry[] {
  if (!selectedPeerId) return logs;
  return logs.filter((entry) => matchesPeerFilter(entry.peerId, selectedPeerId));
}

export function filterRemoteLogCatalogByPeer(
  entries: RemoteLogEntry[],
  selectedPeerId: string | null | undefined,
): RemoteLogEntry[] {
  if (!selectedPeerId) return entries;
  return entries.filter((entry) => matchesPeerFilter(entry.peerId, selectedPeerId));
}

export function filterRemoteLogDownloadByPeer(
  progress: Record<string, RemoteLogDownloadProgress> | null,
  selectedPeerId: string | null | undefined,
): RemoteLogDownloadProgress | null {
  if (!progress) return null;
  return selectedPeerId ? progress[selectedPeerId] ?? null : Object.values(progress).at(-1) ?? null;
}

export function filterRemoteLogDeleteByPeer(
  progress: Record<string, RemoteLogDeleteProgress> | null,
  selectedPeerId: string | null | undefined,
): RemoteLogDeleteProgress | null {
  if (!progress) return null;
  return selectedPeerId ? progress[selectedPeerId] ?? null : Object.values(progress).at(-1) ?? null;
}
