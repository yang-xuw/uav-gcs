import {
  averageMessageRate,
  computeMessageRate,
  matchesGenericMessageQuery,
  sortMessageGroups,
} from '@src/components/session/messages/messageInspectorUtils';
import type { DecodedMessageGroup } from '@src/store/session/types';
import { describe, expect, it } from 'vitest';

function messageGroup(
  messageKey: string,
  messageName: string,
  meta?: Record<string, number | string | boolean | null>,
): DecodedMessageGroup {
  return {
    messageKey,
    messageName,
    count: 1,
    lastSeenMs: 10_000,
    recentTimestamps: [9_000],
    lastMessage: {
      sessionId: 'session-1',
      messageKey,
      messageName,
      timestampMs: 10_000,
      fields: [],
      meta,
    },
  };
}

describe('message inspector utilities', () => {
  it('uses the log time span for average rate and leaves undefined rates blank', () => {
    expect(averageMessageRate(101, 1_000_000, 2_000_000)).toBe(100);
    expect(averageMessageRate(1, 1_000_000, 1_000_000)).toBeNull();
    expect(averageMessageRate(5, 1_000_000, 1_000_000)).toBeNull();
  });
  it('calculates the rolling five-second message rate', () => {
    expect(computeMessageRate([5_000, 5_001, 9_999], 10_000)).toBeCloseTo(0.4);
  });

  it('sorts message names case-insensitively and then uses the key', () => {
    const groups = {
      'beta:2': messageGroup('beta:2', 'Beta'),
      'alpha:2': messageGroup('alpha:2', 'alpha'),
      'alpha:1': messageGroup('alpha:1', 'alpha'),
    };

    expect(sortMessageGroups(groups).map((group) => group.messageKey)).toEqual([
      'alpha:1',
      'alpha:2',
      'beta:2',
    ]);
  });

  it('matches generic messages by name, key, and metadata', () => {
    const group = messageGroup('peer-1:status', 'SystemStatus', {
      source: 'Autopilot',
      sequence: 42,
    });

    expect(matchesGenericMessageQuery(group, 'system')).toBe(true);
    expect(matchesGenericMessageQuery(group, 'peer-1')).toBe(true);
    expect(matchesGenericMessageQuery(group, 'autopilot')).toBe(true);
    expect(matchesGenericMessageQuery(group, '42')).toBe(true);
    expect(matchesGenericMessageQuery(group, 'missing')).toBe(false);
    group.lastMessage.fields = [{ kind: 'number', key: 'acc.1', value: 1 }];
    expect(matchesGenericMessageQuery(group, 'acc[0]')).toBe(true);
    expect(matchesGenericMessageQuery(group, 'acc.1')).toBe(true);
  });
});
