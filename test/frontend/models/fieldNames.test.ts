import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { displayFieldName, displayFieldPath, localFieldKey } from '@src/models/fieldNames';
import type { DecodedMessage } from '@src/models/session';
import { describe, expect, it } from 'vitest';

describe('array field display names', () => {
  it('uses zero-based brackets for nested arrays without changing existing brackets or named axes', () => {
    expect(displayFieldName('acc.1')).toBe('acc[0]');
    expect(displayFieldName('acc.3')).toBe('acc[2]');
    expect(displayFieldName('sensors.2.acc.1')).toBe('sensors[1].acc[0]');
    expect(displayFieldName('matrix.1.3')).toBe('matrix[0][2]');
    expect(displayFieldName('acc[0]')).toBe('acc[0]');
    expect(displayFieldName('axis.x')).toBe('axis.x');
    expect(displayFieldName('1')).toBe('[0]');
  });

  it('keeps peer and message instance identity outside field formatting', () => {
    const message: DecodedMessage = {
      sessionId: 's', peerId: '192.168.1.2:3000', messageKey: 'peer:192.168.1.2:3000:sensor#1',
      messageName: 'sensor#1', timestampMs: 1, fields: [],
    };
    expect(localFieldKey(message, 'sensor#1.acc.1')).toBe('acc.1');
    expect(displayFieldPath(message, 'sensor#1.acc.1')).toBe('peer:192.168.1.2:3000:sensor#1.acc[0]');
  });

  it('changes Plot labels while preserving channel and preset field identities', () => {
    const options = buildMessageOptions([
      { sessionId: 's', channelKey: 'ulg.sensor.acc.1', displayName: 'acc.1', sourceMessageName: 'sensor', sourceFieldKey: 'acc.1' },
      { sessionId: 's', channelKey: 'csv.1', displayName: 'csv.1', sourceMessageName: 'csv', sourceFieldKey: 'csv.1' },
    ], {});
    expect(options.find(option => option.messageName === 'sensor')?.fields[0]).toMatchObject({
      channelKey: 'ulg.sensor.acc.1', fieldKey: 'acc.1', displayName: 'acc[0]',
    });
    expect(options.find(option => option.messageName === 'csv')?.fields[0].displayName).toBe('[0]');
  });
});
