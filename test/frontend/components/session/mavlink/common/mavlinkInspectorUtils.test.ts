import {
  buildFallbackMavlinkSources,
  countMavlinkSources,
  filterMavlinkStatsSources,
  matchesMavlinkMessageQuery,
  mavlinkMessageIdLabel,
  mavlinkSourceLabel,
} from '@src/components/session/mavlink/common/mavlinkInspectorUtils';
import type { MavlinkProtocolStats } from '@src/store/session/mavlinkStats';
import type { DecodedMessageGroup } from '@src/store/session/types';
import { describe, expect, it } from 'vitest';

function mavlinkGroup({
  key,
  name,
  messageId,
  systemId = 1,
  componentId = 1,
  peerId = 'peer-1',
  count = 1,
  lastSeenMs = 10_000,
  fields = [],
}: {
  key: string;
  name: string;
  messageId?: number | string;
  systemId?: number | string;
  componentId?: number | string;
  peerId?: string;
  count?: number;
  lastSeenMs?: number;
  fields?: DecodedMessageGroup['lastMessage']['fields'];
}): DecodedMessageGroup {
  return {
    messageKey: key,
    messageName: name,
    count,
    lastSeenMs,
    recentTimestamps: [lastSeenMs - 1],
    lastMessage: {
      sessionId: 'session-1',
      peerId,
      peerAddr: '127.0.0.1:14550',
      messageKey: key,
      messageName: name,
      timestampMs: lastSeenMs,
      fields,
      meta: {
        messageId: messageId ?? null,
        systemId,
        componentId,
        packetSequence: 7,
      },
    },
  };
}

describe('MAVLink inspector utilities', () => {
  it('formats numeric metadata supplied as either numbers or strings', () => {
    const group = mavlinkGroup({
      key: 'attitude',
      name: 'ATTITUDE',
      messageId: '30',
      systemId: '2',
      componentId: 3,
    });

    expect(mavlinkMessageIdLabel(group)).toBe('30');
    expect(mavlinkSourceLabel(group)).toBe('2/3');
  });

  it('matches MAVLink fields, values, units, source, and peer address', () => {
    const group = mavlinkGroup({
      key: 'vfr-hud',
      name: 'VFR_HUD',
      messageId: 74,
      fields: [{ kind: 'number', key: 'airspeed', value: 12.5, unit: 'm/s' }],
    });

    expect(matchesMavlinkMessageQuery(group, 'airspeed')).toBe(true);
    expect(matchesMavlinkMessageQuery(group, '12.5 m/s')).toBe(true);
    expect(matchesMavlinkMessageQuery(group, '1/1')).toBe(true);
    expect(matchesMavlinkMessageQuery(group, '14550')).toBe(true);
    expect(matchesMavlinkMessageQuery(group, 'not-present')).toBe(false);
    group.lastMessage.fields.push({ kind: 'number', key: 'acc.1', value: 1 });
    expect(matchesMavlinkMessageQuery(group, 'acc[0]')).toBe(true);
  });

  it('aggregates fallback source rows and retains heartbeat state', () => {
    const heartbeat = mavlinkGroup({
      key: 'heartbeat',
      name: 'HEARTBEAT',
      messageId: 0,
      count: 3,
      lastSeenMs: 9_000,
      fields: [
        { kind: 'number', key: 'base_mode', value: 128 },
        { kind: 'string', key: 'autopilot', value: 'ARDUPILOTMEGA' },
      ],
    });
    const attitude = mavlinkGroup({
      key: 'attitude',
      name: 'ATTITUDE',
      messageId: 30,
      count: 5,
      lastSeenMs: 10_000,
    });

    const sources = buildFallbackMavlinkSources({ heartbeat, attitude });

    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      sourceKey: 'peer-1:1/1',
      packetCount: 8,
      lastMessageName: 'ATTITUDE',
      lastMessageId: 30,
      lastSequence: 7,
    });
    expect(sources[0].messageTypeKeys).toEqual(['0:HEARTBEAT', '30:ATTITUDE']);
    expect(sources[0].heartbeat).toMatchObject({
      armed: true,
      autopilot: 'ARDUPILOTMEGA',
      lastSeenMs: 9_000,
    });
  });

  it('filters backend source statistics by peer and counts unique source ids', () => {
    const sourceOne = buildFallbackMavlinkSources({
      first: mavlinkGroup({ key: 'first', name: 'ONE', messageId: 1 }),
    })[0];
    const sourceTwo = buildFallbackMavlinkSources({
      second: mavlinkGroup({
        key: 'second',
        name: 'TWO',
        messageId: 2,
        systemId: 2,
        peerId: 'peer-2',
      }),
    })[0];
    const stats: MavlinkProtocolStats = {
      sources: { one: sourceOne, two: sourceTwo },
      totalPackets: 2,
      totalMissingPackets: 0,
      totalSequenceGaps: 0,
      totalSequenceResets: 0,
    };
    const groups = {
      first: mavlinkGroup({ key: 'first', name: 'ONE', messageId: 1 }),
      duplicate: mavlinkGroup({ key: 'duplicate', name: 'DUP', messageId: 3 }),
      second: mavlinkGroup({
        key: 'second',
        name: 'TWO',
        messageId: 2,
        systemId: 2,
        peerId: 'peer-2',
      }),
    };

    expect(filterMavlinkStatsSources(stats, 'peer-2')).toEqual([sourceTwo]);
    expect(countMavlinkSources(groups)).toBe(2);
  });
});
