import { querySessionMessage, refreshMavlinkParams, saveParameterBatch, setMavlinkParam } from '@src/services/SessionBridge';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

describe('MAVLink parameter routing', () => {
  beforeEach(() => invoke.mockResolvedValue(undefined));

  it('refreshes only the selected transport peer', async () => {
    await refreshMavlinkParams('session', 'peer-a');
    expect(invoke).toHaveBeenCalledWith('send_session_protocol_command', {
      request: { sessionId: 'session', peerId: 'peer-a', commandId: 'mavlink.params.refresh' },
    });
  });

  it('keeps the transport peer as well as the MAVLink system and component on writes', async () => {
    const payload = { name: 'GAIN', value: 2, paramType: 'MAV_PARAM_TYPE_REAL32', systemId: 1, componentId: 1 };
    await setMavlinkParam('session', payload, 'peer-b');
    expect(invoke).toHaveBeenCalledWith('send_session_protocol_command', {
      request: { sessionId: 'session', peerId: 'peer-b', commandId: 'mavlink.params.set', payload },
    });
  });

  it('passes an explicit tuning purpose to native batch validation without changing ordinary saves', async () => {
    const target = { peerId: 'peer-b', systemId: 2, componentId: 1 }, baseline = [{ parameterId: 123, value: [1, 2, 3] }], writes = [{ parameterId: 123, value: [1.5, 2, 3] }];
    await saveParameterBatch('session', target, 'live-save', baseline, writes, 'hash', 'tuning');
    expect(invoke).toHaveBeenLastCalledWith('send_session_protocol_command', { request: { sessionId: 'session', peerId: 'peer-b', commandId: 'mavlink.params.batch', payload: { batchId: 'live-save', systemId: 2, componentId: 1, baseline, writes, metadataHash: 'hash', purpose: 'tuning' } } });
    await saveParameterBatch('session', target, 'ordinary-save', baseline, writes, 'hash');
    expect(invoke.mock.calls.at(-1)![1].request.payload.purpose).toBeUndefined();
  });

  it('preserves negative zero in Hammer single writes and all configuration baselines through JSON IPC', async () => {
    await setMavlinkParam('session', { name: 'vector', value: [-0, 1], paramType: 'HAMMER_PARAM_TYPE_6', protocol: 'hammer', parameterId: 123 });
    const single = JSON.parse(JSON.stringify(invoke.mock.calls.at(-1)![1]));
    expect(single.request.payload.value).toEqual(['-0', 1]);
    await saveParameterBatch('session', { systemId: 2, componentId: 1 }, 'save',
      [{ parameterId: 123, value: [-0, 1] }], [{ parameterId: 123, value: [0, -0] }]);
    const batch = JSON.parse(JSON.stringify(invoke.mock.calls.at(-1)![1]));
    expect(batch.request.payload.baseline[0].value).toEqual(['-0', 1]);
    expect(batch.request.payload.writes[0].value).toEqual([0, '-0']);
  });
});

it('passes history query identity and exact microseconds through the IPC contract', async () => {
  const { messageResponse } = await import('../fixtures/sessionContracts.generated');
  invoke.mockResolvedValueOnce(messageResponse);
  const request = { sessionId: 's', generation: 2, messageKey: 'sensor', timestampUs: 1_000_001 };
  expect(await querySessionMessage(request)).toEqual(messageResponse);
  expect(invoke).toHaveBeenLastCalledWith('query_session_message', { request });
});
