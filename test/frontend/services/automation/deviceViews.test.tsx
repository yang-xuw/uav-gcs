import Px4ShellPanel from '@src/components/session/mavlink/px4/Px4ShellPanel';
import TerminalPanel from '@src/components/session/TerminalPanel';
import { requestShellTarget, useDeviceViewStore } from '@src/services/automation/deviceViews';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { px4Heartbeat } from '../../fixtures/sessionContracts.generated';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send, sendSessionBytes: send }));
vi.mock('@src/components/session/terminal/TerminalView', () => ({
  default: ({ enabled }: { enabled: boolean; }) => <div data-testid="terminal-input">{enabled ? 'enabled' : 'disabled'}</div>,
}));

const identity = { sessionId: 's', generation: 1, systemId: 7, componentId: 1 };
const openCommands = () => send.mock.calls.filter(([command]) => command?.commandId === 'mavlink.shell.open');

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useDeviceViewStore.setState(useDeviceViewStore.getInitialState(), true);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const state = useSessionStore.getState();
  state.addSession({ id: 's', name: 'PX4', parser: { id: 'mavlink' }, transport: { kind: 'serial', port: 'USB', baudRate: 115200 } });
  useSessionStore.setState({ sessionGenerationById: { s: 1 } });
  state.applySessionStatus({ sessionId: 's', status: 'connected' });
  state.applyDecodedMessages([px4Heartbeat]);
});

it('opens the PX4 shell an MCP client requested without a local action', async () => {
  requestShellTarget(identity);
  await act(async () => { render(<Px4ShellPanel sessionId="s" />); });
  expect(openCommands()).toHaveLength(1);
  expect(openCommands()[0][0]).toMatchObject({ sessionId: 's', generation: 1, payload: { systemId: 7, componentId: 1 } });
  expect(useDeviceViewStore.getState().shellViews.s?.identity).toMatchObject({ systemId: 7, componentId: 1 });
});

it('ignores a shell request from an earlier connection', async () => {
  requestShellTarget({ ...identity, generation: 0, systemId: 9 });
  await act(async () => { render(<Px4ShellPanel sessionId="s" />); });
  expect(openCommands()).toHaveLength(1);
  expect(openCommands()[0][0]).toMatchObject({ payload: { systemId: 7 } });
});

it('enables Terminal input as soon as the connection is up', async () => {
  const state = useSessionStore.getState();
  state.addSession({ id: 'terminal', name: 'Terminal', parser: { id: 'terminal' }, transport: { kind: 'serial', port: 'USB', baudRate: 115200 } });
  render(<TerminalPanel sessionId="terminal" />);
  expect(screen.getByTestId('terminal-input').textContent).toBe('disabled');
  await act(async () => state.applySessionStatus({ sessionId: 'terminal', status: 'connected' }));
  expect(screen.getByTestId('terminal-input').textContent).toBe('enabled');
});
