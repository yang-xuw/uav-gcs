import { querySessionMessage, refreshMavlinkParams, setMavlinkParam } from '@src/services/SessionBridge';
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
});

it('passes history query identity and exact microseconds through the IPC contract', async () => {
  const { messageResponse } = await import('../fixtures/sessionContracts.generated');
  invoke.mockResolvedValueOnce(messageResponse);
  const request = { sessionId: 's', generation: 2, messageKey: 'sensor', timestampUs: 1_000_001 };
  expect(await querySessionMessage(request)).toEqual(messageResponse);
  expect(invoke).toHaveBeenLastCalledWith('query_session_message', { request });
});
