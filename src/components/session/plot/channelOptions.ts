import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import { displayFieldName } from '../../../models/fieldNames';
import type { PlotMessageOption } from '../../../models/plot';
import type { ChannelDescriptor } from '../../../models/session';
import { channelMessageIdentity, mavlinkChannelSource } from '../../../models/channelSource';

function inferMessageAndField(channelKey: string): { messageName: string; fieldKey: string; } {
  const parts = channelKey.split('.');
  if (parts.length >= 2) {
    return {
      messageName: parts.slice(0, -1).join('.'),
      fieldKey: parts[parts.length - 1],
    };
  }
  return {
    messageName: 'default',
    fieldKey: channelKey,
  };
}

/** Build available channel list from descriptors + fallback from sample keys. */
export function buildAvailableChannels(
  descriptors: ChannelDescriptor[],
  sampleMap: ChannelSampleMap,
): ChannelDescriptor[] {
  const byKey = new Map<string, ChannelDescriptor>();
  for (const d of descriptors) {
    byKey.set(d.channelKey, d);
  }
  for (const key of Object.keys(sampleMap)) {
    if (!byKey.has(key)) {
      byKey.set(key, {
        sessionId: '',
        channelKey: key,
        displayName: key,
        unit: undefined,
        sourceMessageName: undefined,
        sourceFieldKey: undefined,
        tags: undefined,
      });
    }
  }
  return [...byKey.values()];
}

export function buildMessageOptions(
  descriptors: ChannelDescriptor[],
  sampleMap: ChannelSampleMap,
): PlotMessageOption[] {
  const channels = buildAvailableChannels(descriptors, sampleMap);
  const byMessage = new Map<string, PlotMessageOption>();

  for (const channel of channels) {
    const inferred = inferMessageAndField(channel.channelKey);
    const messageName = channelMessageIdentity(channel) ?? inferred.messageName;
    const mavlinkSource = mavlinkChannelSource(channel);
    const fieldKey = channel.sourceFieldKey ?? inferred.fieldKey;

    let message = byMessage.get(messageName);
    if (!message) {
      message = {
        messageName,
        displayName: mavlinkSource ? `${channel.sourceMessageName} · ${mavlinkSource.systemId}/${mavlinkSource.componentId}${mavlinkSource.peerId ? ` · ${mavlinkSource.peerAddr ?? mavlinkSource.peerId}` : ''}` : messageName,
        fields: [],
        ...(mavlinkSource ? { mavlinkSource, sourceMessageName: channel.sourceMessageName } : {}),
      };
      byMessage.set(messageName, message);
    }

    if (!message.fields.some((field) => field.channelKey === channel.channelKey)) {
      message.fields.push({
        channelKey: channel.channelKey,
        fieldKey,
        displayName: displayFieldName(fieldKey.startsWith(`${messageName}.`) ? fieldKey.slice(messageName.length + 1) : fieldKey),
        unit: channel.unit,
      });
    }
  }

  return [...byMessage.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}
