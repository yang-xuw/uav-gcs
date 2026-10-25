import { displayFieldPath } from '../../../../models/fieldNames';
import type {
  MavlinkHeartbeatSummary,
  MavlinkProtocolStats,
  MavlinkSourceStats,
} from '../../../../store/session/mavlinkStats';
import type { DecodedMessageGroup } from '../../../../store/session/types';

type DecodedField = DecodedMessageGroup['lastMessage']['fields'][number];

function metaNumber(group: DecodedMessageGroup, key: string): number | null {
  const value = group.lastMessage.meta?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function messageId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'messageId');
}

function systemId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'systemId');
}

function componentId(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'componentId');
}

function packetSequence(group: DecodedMessageGroup): number | null {
  return metaNumber(group, 'packetSequence') ?? metaNumber(group, 'sequence');
}

export function mavlinkSourceLabel(group: DecodedMessageGroup): string {
  const system = systemId(group);
  const component = componentId(group);
  return system == null || component == null ? '-' : `${system}/${component}`;
}

export function mavlinkMessageIdLabel(group: DecodedMessageGroup): string {
  const id = messageId(group);
  return id == null ? '-' : String(id);
}

function fieldValueToText(field: DecodedField): string {
  switch (field.kind) {
    case 'number':
      if (field.value == null) return '—';
      return field.unit ? `${field.value} ${field.unit}` : String(field.value);
    case 'string':
      return field.value;
    case 'boolean':
      return field.value ? 'true' : 'false';
    case 'array':
      return JSON.stringify(field.value);
    default:
      return '';
  }
}

export function matchesMavlinkMessageQuery(
  group: DecodedMessageGroup,
  query: string,
): boolean {
  const values = [
    group.messageName,
    group.messageKey,
    mavlinkMessageIdLabel(group),
    mavlinkSourceLabel(group),
    group.lastMessage.peerAddr ?? '',
  ];

  for (const [key, value] of Object.entries(group.lastMessage.meta ?? {})) {
    values.push(key, value == null ? 'null' : String(value));
  }
  for (const field of group.lastMessage.fields) {
    values.push(field.key, displayFieldPath(group.lastMessage, field.key), field.kind, fieldValueToText(field));
  }

  return values.some((value) => value.toLowerCase().includes(query));
}

function groupHeartbeatSummary(
  group: DecodedMessageGroup,
): MavlinkHeartbeatSummary | undefined {
  if (group.messageName.toUpperCase() !== 'HEARTBEAT') return undefined;

  const fieldValue = (key: string): string | number | boolean | null => {
    const field = group.lastMessage.fields.find((item) => item.key === key);
    if (!field) return null;
    switch (field.kind) {
      case 'number':
      case 'string':
      case 'boolean':
        return field.value;
      case 'array':
        return JSON.stringify(field.value);
      default:
        return null;
    }
  };
  const fieldString = (key: string): string | null => {
    const value = fieldValue(key);
    return value == null ? null : String(value);
  };
  const baseMode = fieldValue('base_mode');
  const armed = typeof baseMode === 'number'
    ? (Math.trunc(baseMode) & 128) !== 0
    : typeof baseMode === 'string' && baseMode.includes('MAV_MODE_FLAG_SAFETY_ARMED');

  return {
    armed,
    vehicleType: fieldString('mavtype') ?? fieldString('type'),
    autopilot: fieldString('autopilot'),
    baseMode: fieldString('base_mode'),
    customMode: fieldString('custom_mode'),
    systemStatus: fieldString('system_status'),
    lastSeenMs: group.lastSeenMs,
  };
}

export function buildFallbackMavlinkSources(
  groups: Record<string, DecodedMessageGroup>,
): MavlinkSourceStats[] {
  const sources: Record<string, MavlinkSourceStats> = {};

  for (const group of Object.values(groups)) {
    const system = systemId(group);
    const component = componentId(group);
    const id = messageId(group);
    if (system == null || component == null || id == null) continue;

    const sourceKey = `${group.lastMessage.peerId ?? 'local'}:${system}/${component}`;
    const existing = sources[sourceKey];
    const messageTypeKey = `${id}:${group.messageName}`;
    const messageTypeKeys = existing?.messageTypeKeys.includes(messageTypeKey)
      ? existing.messageTypeKeys
      : [...(existing?.messageTypeKeys ?? []), messageTypeKey].sort();
    const isNewer = !existing || group.lastSeenMs >= existing.lastSeenMs;

    sources[sourceKey] = {
      sourceKey,
      peerId: group.lastMessage.peerId,
      peerAddr: group.lastMessage.peerAddr,
      systemId: system,
      componentId: component,
      packetCount: (existing?.packetCount ?? 0) + group.count,
      messageTypeKeys,
      lastMessageName: isNewer ? group.messageName : existing.lastMessageName,
      lastMessageId: isNewer ? id : existing.lastMessageId,
      lastSequence: isNewer ? packetSequence(group) : existing.lastSequence,
      missingPackets: 0,
      sequenceGaps: 0,
      sequenceResets: 0,
      lastSeenMs: isNewer ? group.lastSeenMs : existing.lastSeenMs,
      recentTimestamps: [
        ...(existing?.recentTimestamps ?? []),
        ...group.recentTimestamps,
      ].slice(-5000),
      heartbeat: groupHeartbeatSummary(group) ?? existing?.heartbeat,
    };
  }

  return Object.values(sources);
}

export function filterMavlinkStatsSources(
  stats: MavlinkProtocolStats,
  selectedPeerId: string | null,
): MavlinkSourceStats[] {
  return Object.values(stats.sources).filter(
    (source) => !selectedPeerId || source.peerId === selectedPeerId,
  );
}

export function countMavlinkSources(
  groups: Record<string, DecodedMessageGroup>,
): number {
  const sources = new Set<string>();
  for (const group of Object.values(groups)) {
    const source = mavlinkSourceLabel(group);
    if (source !== '-') sources.add(source);
  }
  return sources.size;
}
