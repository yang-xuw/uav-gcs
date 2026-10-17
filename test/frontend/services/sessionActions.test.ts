import type { SessionConfig } from '@src/models/session';
import { closeSession, connectSession, createSession, updateSession } from '@src/services/sessionActions';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  connectSession: vi.fn(),
  disconnectSession: vi.fn(),
  removeSession: vi.fn(),
}));
vi.mock('@src/services/SessionBridge', () => bridge);
const config: SessionConfig = {
  id: 's',
  name: 's',
  transport: { kind: 'tcp-client', host: 'localhost', port: 14550 },
  parser: { id: 'mavlink' },
};

beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  for (const fn of Object.values(bridge)) fn.mockReset().mockResolvedValue(undefined);
});

describe('session lifecycle operations', () => {
  it('preserves current cache limits when editing connection settings', async () => {
    useSessionStore.getState().addSession({ ...config, limits: { logs: 400 } });
    useSessionStore.getState().setRawFrameLimit('s', 300);
    await updateSession({ ...config, name: 'Edited connection' });
    const updated = useSessionStore.getState().sessionsById.s;
    expect(updated.name).toBe('Edited connection');
    expect(updated.limits).toMatchObject({ rawFrames: 300, logs: 400 });
  });

  it('registers a session in the UI only after backend creation succeeds', async () => {
    bridge.createSession.mockRejectedValue(new Error('invalid transport'));
    await expect(createSession(config)).rejects.toThrow('invalid transport');
    expect(useSessionStore.getState().sessionsById.s).toBeUndefined();
  });

  it('waits for disconnect cleanup before removing either definition', async () => {
    useSessionStore.getState().addSession(config);
    let stop!: () => void;
    bridge.disconnectSession.mockReturnValue(new Promise<void>((resolve) => { stop = resolve; }));
    const closing = closeSession('s');
    expect(bridge.removeSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessionsById.s).toBeDefined();
    stop();
    await closing;
    expect(bridge.removeSession).toHaveBeenCalledWith('s');
    expect(useSessionStore.getState().sessionsById.s).toBeUndefined();
  });

  it('retains the session and exposes an error when shutdown fails', async () => {
    useSessionStore.getState().addSession(config);
    bridge.disconnectSession.mockRejectedValue(new Error('shutdown timeout'));
    await expect(closeSession('s')).rejects.toThrow('shutdown timeout');
    expect(bridge.removeSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessionsById.s).toBeDefined();
    expect(useSessionStore.getState().sessionStatusById.s).toBe('error');
  });

  it('closes an archive entirely in the frontend and rejects connecting it', async () => {
    useSessionStore.getState().addSession({ ...config, transport: { kind: 'file', path: '/logs/test.ugs', readOnly: true } });
    await expect(connectSession('s')).rejects.toThrow('Archives');
    await closeSession('s');
    expect(bridge.connectSession).not.toHaveBeenCalled();
    expect(bridge.disconnectSession).not.toHaveBeenCalled();
    expect(bridge.removeSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().sessionsById.s).toBeUndefined();
  });
});

it('ignores the late startup failure after a completed disconnect', async () => {
  const { disconnectSession } = await import('@src/services/sessionActions');
  useSessionStore.getState().addSession(config);
  let fail!: (error: Error) => void;
  bridge.connectSession.mockReturnValue(new Promise<void>((_resolve, reject) => { fail = reject; }));
  const connecting = connectSession('s');
  const rejected = expect(connecting).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(bridge.connectSession).toHaveBeenCalledWith('s'));
  await disconnectSession('s');
  fail(new Error('cancelled'));
  await rejected;
  expect(useSessionStore.getState().sessionStatusById.s).toBe('idle');
  expect(useSessionStore.getState().workspaceErrorsBySession.s).toBeUndefined();
});

it('coalesces closing and prevents reconnecting while backend teardown is pending', async () => {
  useSessionStore.getState().addSession(config);
  let stopped!: () => void;
  bridge.disconnectSession.mockReturnValue(new Promise<void>(resolve => { stopped = resolve; }));
  const first = closeSession('s');
  const second = closeSession('s');
  await expect(connectSession('s')).rejects.toThrow('is closing');
  expect(bridge.disconnectSession).toHaveBeenCalledTimes(1);
  stopped();
  await Promise.all([first, second]);
  expect(bridge.removeSession).toHaveBeenCalledTimes(1);
});
