import type { DecodedMessage, MavlinkAutopilotVersion, MavlinkParameterValue } from '../../models/session';
import {
  EMPTY_MAVLINK_PROTOCOL_STATS,
  MAVLINK_FORWARD_GAP_LIMIT,
  MAVLINK_SEQUENCE_MODULO,
  MAX_RATE_TIMESTAMPS_PER_GROUP,
  RATE_WINDOW_MS,
} from './defaults';
import { matchesPeerFilter } from './peerFilters';

export interface MavlinkHeartbeatSummary {
  armed: boolean;
  vehicleType?: string | null;
  autopilot?: string | null;
  baseMode?: string | null;
  customMode?: string | null;
  systemStatus?: string | null;
  lastSeenMs: number;
}

export interface MavlinkSourceStats {
  sourceKey: string;
  peerId?: string;
  peerAddr?: string;
  systemId: number;
  componentId: number;
  packetCount: number;
  messageTypeKeys: string[];
  lastMessageName: string;
  lastMessageId: number;
  lastSequence: number | null;
  missingPackets: number;
  sequenceGaps: number;
  sequenceResets: number;
  lastSeenMs: number;
  recentTimestamps: number[];
  heartbeat?: MavlinkHeartbeatSummary;
}

export interface MavlinkProtocolStats {
  sources: Record<string, MavlinkSourceStats>;
  totalPackets: number;
  totalMissingPackets: number;
  totalSequenceGaps: number;
  totalSequenceResets: number;
}

export interface MavlinkSourceStatsDraft {
  sourceKey: string;
  peerId?: string;
  peerAddr?: string;
  systemId: number;
  componentId: number;
  packetCount: number;
  messageTypeKeys: Set<string>;
  lastMessageName: string;
  lastMessageId: number;
  lastSequence: number | null;
  missingPackets: number;
  sequenceGaps: number;
  sequenceResets: number;
  lastSeenMs: number;
  recentTimestamps: number[];
  heartbeat?: MavlinkHeartbeatSummary;
}

export function decodedMetaNumber(message: DecodedMessage, key: string): number | null {
  const value = message.meta?.[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function decodedFieldValue(message: DecodedMessage, key: string): string | number | boolean | null {
  const field = message.fields.find((item) => item.key === key);
  if (!field) return null;
  switch (field.kind) {
    case 'number':
      return field.value;
    case 'string':
      return field.value;
    case 'boolean':
      return field.value;
    case 'array':
      return JSON.stringify(field.value);
    default:
      return null;
  }
}

export function decodedFieldString(message: DecodedMessage, key: string): string | null {
  const value = decodedFieldValue(message, key);
  if (value == null) return null;
  return String(value);
}

export function heartbeatArmed(message: DecodedMessage): boolean {
  const baseMode = decodedFieldValue(message, 'base_mode');
  if (typeof baseMode === 'number') {
    return (Math.trunc(baseMode) & 128) !== 0;
  }
  if (typeof baseMode === 'string') {
    return baseMode.includes('MAV_MODE_FLAG_SAFETY_ARMED');
  }
  return false;
}

export function heartbeatSummary(message: DecodedMessage): MavlinkHeartbeatSummary | undefined {
  if (message.messageName.toUpperCase() !== 'HEARTBEAT') return undefined;
  return {
    armed: heartbeatArmed(message),
    vehicleType: decodedFieldString(message, 'mavtype') ?? decodedFieldString(message, 'type'),
    autopilot: decodedFieldString(message, 'autopilot'),
    baseMode: decodedFieldString(message, 'base_mode'),
    customMode: decodedFieldString(message, 'custom_mode'),
    systemStatus: decodedFieldString(message, 'system_status'),
    lastSeenMs: message.timestampMs,
  };
}

export function mavlinkSourceKey(
  message: DecodedMessage,
  systemId: number,
  componentId: number,
): string {
  return `${message.peerId ?? 'local'}:${systemId}/${componentId}`;
}

export function mavlinkParamKey(param: MavlinkParameterValue): string {
  const identity = param.protocol === 'hammer' && param.parameterId !== undefined ? `hammer/${param.parameterId}` : param.name;
  return `${param.peerId ?? 'local'}:${param.systemId}/${param.componentId}:${identity}`;
}

export function mavlinkAutopilotVersionKey(version: MavlinkAutopilotVersion): string {
  return `${version.peerId ?? 'local'}:${version.systemId}/${version.componentId}`;
}

export function mavlinkSequenceDelta(
  previousSequence: number | null,
  currentSequence: number,
): { missingPackets: number; sequenceGap: number; sequenceReset: number; } {
  if (previousSequence == null) {
    return { missingPackets: 0, sequenceGap: 0, sequenceReset: 0 };
  }

  const expected = (previousSequence + 1) % MAVLINK_SEQUENCE_MODULO;
  if (currentSequence === expected) {
    return { missingPackets: 0, sequenceGap: 0, sequenceReset: 0 };
  }

  const forwardGap =
    (currentSequence - expected + MAVLINK_SEQUENCE_MODULO) % MAVLINK_SEQUENCE_MODULO;
  if (forwardGap > 0 && forwardGap <= MAVLINK_FORWARD_GAP_LIMIT) {
    return { missingPackets: forwardGap, sequenceGap: 1, sequenceReset: 0 };
  }

  return { missingPackets: 0, sequenceGap: 0, sequenceReset: 1 };
}

export function summarizeMavlinkSources(
  sources: Record<string, MavlinkSourceStats>,
): Omit<MavlinkProtocolStats, 'sources'> {
  let totalPackets = 0;
  let totalMissingPackets = 0;
  let totalSequenceGaps = 0;
  let totalSequenceResets = 0;

  for (const source of Object.values(sources)) {
    totalPackets += source.packetCount;
    totalMissingPackets += source.missingPackets;
    totalSequenceGaps += source.sequenceGaps;
    totalSequenceResets += source.sequenceResets;
  }

  return {
    totalPackets,
    totalMissingPackets,
    totalSequenceGaps,
    totalSequenceResets,
  };
}

export function clearMavlinkProtocolStats(
  current: MavlinkProtocolStats | undefined,
  peerId: string | null | undefined,
): MavlinkProtocolStats {
  if (!peerId || !current) return EMPTY_MAVLINK_PROTOCOL_STATS;

  const sources = Object.fromEntries(
    Object.entries(current.sources).filter(([, source]) =>
      !matchesPeerFilter(source.peerId, peerId),
    ),
  );

  return {
    sources,
    ...summarizeMavlinkSources(sources),
  };
}

export function createMavlinkSourceStatsDraft(
  sourceKey: string,
  systemId: number,
  componentId: number,
  existing?: MavlinkSourceStats,
): MavlinkSourceStatsDraft {
  return {
    sourceKey,
    peerId: existing?.peerId,
    peerAddr: existing?.peerAddr,
    systemId,
    componentId,
    packetCount: existing?.packetCount ?? 0,
    messageTypeKeys: new Set(existing?.messageTypeKeys ?? []),
    lastMessageName: existing?.lastMessageName ?? '',
    lastMessageId: existing?.lastMessageId ?? 0,
    lastSequence: existing?.lastSequence ?? null,
    missingPackets: existing?.missingPackets ?? 0,
    sequenceGaps: existing?.sequenceGaps ?? 0,
    sequenceResets: existing?.sequenceResets ?? 0,
    lastSeenMs: existing?.lastSeenMs ?? 0,
    recentTimestamps: existing?.recentTimestamps.slice() ?? [],
    heartbeat: existing?.heartbeat,
  };
}

export function finalizeMavlinkSourceStatsDraft(
  draft: MavlinkSourceStatsDraft,
): MavlinkSourceStats {
  const cutoff = draft.lastSeenMs - RATE_WINDOW_MS;
  return {
    sourceKey: draft.sourceKey,
    peerId: draft.peerId,
    peerAddr: draft.peerAddr,
    systemId: draft.systemId,
    componentId: draft.componentId,
    packetCount: draft.packetCount,
    messageTypeKeys: [...draft.messageTypeKeys].sort(),
    lastMessageName: draft.lastMessageName,
    lastMessageId: draft.lastMessageId,
    lastSequence: draft.lastSequence,
    missingPackets: draft.missingPackets,
    sequenceGaps: draft.sequenceGaps,
    sequenceResets: draft.sequenceResets,
    lastSeenMs: draft.lastSeenMs,
    recentTimestamps: draft.recentTimestamps
      .filter((timestamp) => timestamp > cutoff)
      .slice(-MAX_RATE_TIMESTAMPS_PER_GROUP),
    heartbeat: draft.heartbeat,
  };
}

export function updateMavlinkProtocolStatsBatch(
  current: MavlinkProtocolStats,
  messages: DecodedMessage[],
): MavlinkProtocolStats {
  if (messages.length === 0) {
    return current;
  }

  const drafts: Record<string, MavlinkSourceStatsDraft> = {};
  let totalPackets = current.totalPackets;
  let totalMissingPackets = current.totalMissingPackets;
  let totalSequenceGaps = current.totalSequenceGaps;
  let totalSequenceResets = current.totalSequenceResets;
  let changed = false;

  for (const message of messages) {
    const systemId = decodedMetaNumber(message, 'systemId');
    const componentId = decodedMetaNumber(message, 'componentId');
    const messageId = decodedMetaNumber(message, 'messageId');
    const packetSequence =
      decodedMetaNumber(message, 'packetSequence') ?? decodedMetaNumber(message, 'sequence');

    if (
      systemId == null
      || componentId == null
      || packetSequence == null
      || messageId == null
    ) {
      continue;
    }

    const normalizedSystemId = Math.trunc(systemId);
    const normalizedComponentId = Math.trunc(componentId);
    const normalizedSequence =
      ((Math.trunc(packetSequence) % MAVLINK_SEQUENCE_MODULO) + MAVLINK_SEQUENCE_MODULO)
      % MAVLINK_SEQUENCE_MODULO;
    const sourceKey = mavlinkSourceKey(message, normalizedSystemId, normalizedComponentId);
    const draft = drafts[sourceKey] ?? createMavlinkSourceStatsDraft(
      sourceKey,
      normalizedSystemId,
      normalizedComponentId,
      current.sources[sourceKey],
    );
    drafts[sourceKey] = draft;

    const sequenceDelta = mavlinkSequenceDelta(draft.lastSequence, normalizedSequence);
    const normalizedMessageId = Math.trunc(messageId);
    draft.peerId = message.peerId;
    draft.peerAddr = message.peerAddr;
    draft.packetCount += 1;
    draft.messageTypeKeys.add(`${normalizedMessageId}:${message.messageName}`);
    draft.lastMessageName = message.messageName;
    draft.lastMessageId = normalizedMessageId;
    draft.lastSequence = normalizedSequence;
    draft.missingPackets += sequenceDelta.missingPackets;
    draft.sequenceGaps += sequenceDelta.sequenceGap;
    draft.sequenceResets += sequenceDelta.sequenceReset;
    draft.lastSeenMs = message.timestampMs;
    draft.recentTimestamps.push(message.timestampMs);
    draft.heartbeat = heartbeatSummary(message) ?? draft.heartbeat;

    totalPackets += 1;
    totalMissingPackets += sequenceDelta.missingPackets;
    totalSequenceGaps += sequenceDelta.sequenceGap;
    totalSequenceResets += sequenceDelta.sequenceReset;
    changed = true;
  }

  if (!changed) {
    return current;
  }

  const sources = { ...current.sources };
  for (const draft of Object.values(drafts)) {
    sources[draft.sourceKey] = finalizeMavlinkSourceStatsDraft(draft);
  }

  return {
    sources,
    totalPackets,
    totalMissingPackets,
    totalSequenceGaps,
    totalSequenceResets,
  };
}
