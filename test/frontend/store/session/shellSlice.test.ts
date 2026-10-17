import { initialSessionState } from '@src/store/session/initialState';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, expect, it } from 'vitest';

beforeEach(() => {
  useSessionStore.setState({ ...initialSessionState });
  useSessionStore.getState().addSession({
    id: 's',
    name: 'PX4',
    parser: { id: 'mavlink' },
    transport: { kind: 'serial', port: 'USB', baudRate: 115200 },
  });
});

it('accounts for shell history, bounds scrollback and clears it on reconnect or removal', () => {
  const chunks = Array.from({ length: 4200 }, (_, index) => ({
    sessionId: 's', shellId: 'shell', sequence: index + 1, data: Array(70).fill(65) as number[],
  }));
  useSessionStore.getState().applyMavlinkShellOutput(chunks);
  const state = useSessionStore.getState();
  expect(state.mavlinkShellOutputBySession.s[0].sequence).toBeGreaterThan(1);
  expect(state.mavlinkShellOutputBySession.s.at(-1)?.sequence).toBe(4200);
  expect(state.cacheEstimatedBytes).toBeGreaterThan(4200 * 70);
  useSessionStore.getState().applySessionStatus({ sessionId: 's', status: 'connecting' });
  expect(useSessionStore.getState().mavlinkShellOutputBySession.s).toEqual([]);
  useSessionStore.getState().removeSessionDef('s');
  useSessionStore.getState().applyMavlinkShellOutput(chunks);
  expect(useSessionStore.getState().mavlinkShellOutputBySession.s).toBeUndefined();
});

it('releases old shell scrollback under memory pressure without failing the connection', () => {
  useSessionStore.getState().applyMavlinkShellOutput(Array.from({ length: 100 }, (_, index) => ({
    sessionId: 's', shellId: 'shell', sequence: index, data: Array(70).fill(65) as number[],
  })));
  useSessionStore.setState({ cacheBudgetBytes: 1024 });
  expect(useSessionStore.getState().cacheEstimatedBytes).toBeLessThanOrEqual(1024);
  expect(useSessionStore.getState().cacheErrorsBySession.s).toBeUndefined();
});
