import { describe, expect, it } from 'vitest';
import type { DecodedMessageGroup } from '@src/store/session/types';
import {
  computeMessageRate,
  matchesGenericMessageQuery,
  sortMessageGroups,
} from '@src/components/session/messages/messageInspectorUtils';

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
  });
});
