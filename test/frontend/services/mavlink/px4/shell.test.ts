import { openMavlinkShell, type MavlinkShellTarget } from '@src/services/mavlink/px4/shell';
import { initialSessionState } from '@src/store/session/initialState';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send }));
const target: MavlinkShellTarget = { sessionId: 's', generation: 3, systemId: 7, componentId: 1 };

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState({ ...initialSessionState });
  useSessionStore.getState().addSession({
    id: 's',
    name: 'PX4',
    parser: { id: 'mavlink' },
    transport: { kind: 'serial', port: 'USB', baudRate: 115200 },
  });
  useSessionStore.setState({ sessionStatusById: { s: 'connected' }, sessionGenerationById: { s: 3 } });
});

describe('MAVLink shell connection lifetime', () => {
  it('orders open, input and release and splits large pastes without dropping bytes', async () => {
    const shell = openMavlinkShell(target);
    expect(await shell.opened).toBe(true);
    const bytes = Array.from({ length: 9000 }, (_, i) => i % 256);
    await shell.write(bytes);
    await shell.close();
    const requests = send.mock.calls.map(([request]) => request);
    expect(requests.map(request => request.commandId)).toEqual([
      'mavlink.shell.open', 'mavlink.shell.write', 'mavlink.shell.write', 'mavlink.shell.write', 'mavlink.shell.close',
    ]);
    expect(requests.slice(1, -1).flatMap(request => request.payload.bytes)).toEqual(bytes);
    expect(requests.every(request => request.payload.shellId === shell.shellId)).toBe(true);
    expect(requests[0].payload).toMatchObject({ systemId: 7, componentId: 1 });
  });

  it('cancels an opening abandoned before its IPC request starts', async () => {
    const old = openMavlinkShell(target);
    const closed = old.close();
    const next = openMavlinkShell(target);
    expect(await old.opened).toBe(false);
    await closed;
    expect(await next.opened).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].payload.shellId).toBe(next.shellId);
    await next.close();
  });

  it('releases an in-flight old opening before starting a replacement', async () => {
    let finish!: () => void;
    send.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const old = openMavlinkShell(target);
    await Promise.resolve();
    const staleInput = old.write([13]);
    const closed = old.close();
    const next = openMavlinkShell(target);
    finish();
    await Promise.all([old.opened, staleInput, closed, next.opened]);
    expect(send.mock.calls.map(([request]) => [request.commandId, request.payload.shellId])).toEqual([
      ['mavlink.shell.open', old.shellId], ['mavlink.shell.close', old.shellId], ['mavlink.shell.open', next.shellId],
    ]);
    await next.close();
  });

  it('drops queued input and cleanup when the connection generation changes', async () => {
    const shell = openMavlinkShell(target);
    await shell.opened;
    useSessionStore.setState({ sessionGenerationById: { s: 4 } });
    await shell.write([13]);
    await shell.close();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('targets a single peer and stops writing after it disconnects', async () => {
    const peer = { peerId: 'p1', peerAddr: '127.0.0.1:1', connected: true, connectedAtMs: 0, rxBytes: 1, txBytes: 0 };
    useSessionStore.getState().applySessionPeers('s', [peer, { ...peer, peerId: 'p2' }]);
    const shell = openMavlinkShell({ ...target, peerId: 'p1' });
    await shell.opened;
    await shell.write([65]);
    useSessionStore.getState().applySessionPeers('s', [{ ...peer, connected: false }]);
    await shell.write([13]);
    await shell.close();
    expect(send.mock.calls).toHaveLength(2);
    expect(send.mock.calls.every(([request]) => request.peerId === 'p1')).toBe(true);
  });
});
