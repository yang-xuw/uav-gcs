import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import MavlinkDecodedPanel from '@src/components/session/mavlink/common/MavlinkDecodedPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import { useSessionStore } from '@src/store/useSessionStore';
import { hammerTelemetryMessages } from '../../../../../fixtures/hammerTelemetry.generated';
import { messageIntervalKey } from '@src/models/mavlink/messageInterval';

const send = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: send }));
const sid = 'telemetry';
const key = messageIntervalKey({ peerId: 'device', systemId: 7, componentId: 2, messageId: 200003 });
beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
  store.setSessionStatusLocally(sid, 'connected');
  store.applySessionPeers(sid, [{ peerId: 'device', peerAddr: 'device', connected: true, connectedAtMs: 1, rxBytes: 0, txBytes: 0 }]);
  store.applyDecodedMessages(hammerTelemetryMessages);
});
function open() {
  render(<><MavlinkDecodedPanel sessionId={sid} /><ContextMenuHost /></>);
  fireEvent.click(screen.getByRole('button', { name: /^HAMMER_THRUST_TORQUE_SETPOINT/ }));
  fireEvent.contextMenu(screen.getByRole('button', { name: /^HAMMER_MOTOR_SETPOINT/ }));
  expect(screen.getByRole('menuitem', { name: 'Copy message JSON' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Set message rate…' }));
}
it('sets the right-clicked message without selecting it and confirms only after ACK', async () => {
  open();
  expect(screen.getByRole('dialog').textContent).toContain('200003');
  fireEvent.change(screen.getByLabelText('Send rate (Hz)'), { target: { value: '.5' } });
  await act(async () => fireEvent.click(screen.getByText('Apply')));
  expect(send.mock.calls[0][0].payload).toMatchObject({ messageId: 200003, intervalUs: 2_000_000, systemId: 7, componentId: 2 });
  expect(screen.getByRole('status').textContent).toContain('Waiting');
  const status = useSessionStore.getState().messageIntervalsBySession[sid][key];
  act(() => useSessionStore.getState().applyMessageIntervals([{ ...status, state: 'accepted' }]));
  expect(screen.getByText('Accepted · 0.5 Hz')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'HAMMER_THRUST_TORQUE_SETPOINT' })).toBeTruthy();
});
it('supports stop, restore and a rejected command without claiming success', async () => {
  open();
  await act(async () => fireEvent.click(screen.getByText('Stop stream')));
  expect(send.mock.calls[0][0].payload.intervalUs).toBe(-1);
  act(() => useSessionStore.getState().applyMessageIntervals([{ ...useSessionStore.getState().messageIntervalsBySession[sid][key], state: 'accepted' }]));
  expect(screen.getByText('Stream stopped')).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByText('Restore default')));
  expect(send.mock.calls[1][0].payload.intervalUs).toBe(0);
  act(() => useSessionStore.getState().applyMessageIntervals([{ ...useSessionStore.getState().messageIntervalsBySession[sid][key], state: 'rejected', message: 'Rate change rejected: UNSUPPORTED' }]));
  expect(screen.getByRole('alert').textContent).toContain('UNSUPPORTED');
});
it('validates the range and locks an old menu after the connection changes', async () => {
  open();
  fireEvent.change(screen.getByLabelText('Send rate (Hz)'), { target: { value: '501' } });
  fireEvent.click(screen.getByText('Apply'));
  expect(screen.getByRole('alert').textContent).toContain('500');
  expect(send).not.toHaveBeenCalled();
  act(() => useSessionStore.setState({ sessionGenerationById: { [sid]: 1 } }));
  expect((screen.getByText('Apply') as HTMLButtonElement).disabled).toBe(true);
});
