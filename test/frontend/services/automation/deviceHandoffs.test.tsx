import Px4ShellPanel from '@src/components/session/mavlink/px4/Px4ShellPanel';
import TerminalPanel from '@src/components/session/TerminalPanel';
import { revokeDeviceHandoffs, stageSessionDraft, useDeviceHandoffStore } from '@src/services/automation/deviceHandoffs';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { px4Heartbeat } from '../../fixtures/sessionContracts.generated';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send, sendSessionBytes: send }));
vi.mock('@src/components/session/terminal/TerminalView', () => ({
  default: ({ enabled }: { enabled: boolean; }) => <div data-testid="terminal-input">{enabled ? 'enabled' : 'disabled'}</div>,
}));

const identity = { sessionId: 's', generation: 1, systemId: 7, componentId: 1 };

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useDeviceHandoffStore.setState(useDeviceHandoffStore.getInitialState(), true);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const state = useSessionStore.getState();
  state.addSession({ id: 's', name: 'PX4', parser: { id: 'mavlink' }, transport: { kind: 'serial', port: 'USB', baudRate: 115200 } });
  useSessionStore.setState({ sessionGenerationById: { s: 1 } });
  state.applySessionStatus({ sessionId: 's', status: 'connected' });
  state.applyDecodedMessages([px4Heartbeat]);
});

it('requires a local action to open an MCP-requested PX4 shell even after access is revoked', async () => {
  stageSessionDraft({
    id: 'draft-1', kind: 'shell', clientId: 'mcp', clientName: 'Local client', identity, text: 'ver all\n',
  });
  render(<Px4ShellPanel sessionId="s" />);
  expect(screen.getByLabelText('Automation draft').textContent).toContain('ver all\\n');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open PX4 shell' })));
  expect(send).not.toHaveBeenCalled();
  await act(async () => revokeDeviceHandoffs('mcp'));
  expect(screen.queryByLabelText('Automation draft')).toBeNull();
  expect(screen.getByRole('button', { name: 'Open PX4 shell' })).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  const state = useSessionStore.getState();
  await act(async () => {
    useSessionStore.setState({ sessionGenerationById: { s: 2 } });
    state.applySessionStatus({ sessionId: 's', status: 'connecting' });
    state.applySessionStatus({ sessionId: 's', status: 'connected' });
    state.applyDecodedMessages([px4Heartbeat]);
  });
  expect(screen.getByRole('button', { name: 'Open PX4 shell' })).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

it('keeps Terminal input disabled while replaying output for a draft and after its revocation', async () => {
  const state = useSessionStore.getState();
  state.addSession({ id: 'terminal', name: 'Terminal', parser: { id: 'terminal' }, transport: { kind: 'serial', port: 'USB', baudRate: 115200 } });
  useSessionStore.setState(current => ({ sessionGenerationById: { ...current.sessionGenerationById, terminal: 3 } }));
  state.applySessionStatus({ sessionId: 'terminal', status: 'connected' });
  stageSessionDraft({
    id: 'draft-2', kind: 'terminal', clientId: 'mcp', clientName: 'Local client', identity: { sessionId: 'terminal', generation: 3 }, text: 'show info\n',
  });
  render(<TerminalPanel sessionId="terminal" />);
  expect(screen.getByTestId('terminal-input').textContent).toBe('disabled');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send draft' })));
  expect(send).not.toHaveBeenCalled();
  await act(async () => revokeDeviceHandoffs());
  expect(screen.getByTestId('terminal-input').textContent).toBe('disabled');
  expect(screen.getByRole('button', { name: 'Enable Terminal input' })).toBeTruthy();
});
