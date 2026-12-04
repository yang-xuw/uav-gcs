import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import OverviewToolActions from '@src/components/session/mavlink/common/flight/OverviewToolActions';
import HammerDevicePanel from '@src/components/session/mavlink/hammer/HammerDevicePanel';
import { useSessionStore } from '@src/store/useSessionStore';
import { radioHeartbeat, radioParameters } from '../../../fixtures/radio';
import { tuningParameters } from '../../../fixtures/tuning';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: refresh }));
const sid = 'vehicles';
function heartbeat(systemId: number, px4: boolean, peerId?: string) {
  const message = radioHeartbeat(sid, false);
  useSessionStore.getState().applyDecodedMessages([{ ...message, peerId, messageKey: `heartbeat:${peerId}:${systemId}`,
    meta: { ...message.meta, systemId }, fields: message.fields.map(field => field.key === 'autopilot'
      ? { kind: 'string', key: 'autopilot', value: px4 ? 'MAV_AUTOPILOT_PX4' : 'MAV_AUTOPILOT_GENERIC' } : field) }]);
}
beforeEach(() => {
  refresh.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sid, name: 'Devices', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
  useSessionStore.getState().setSessionStatusLocally(sid, 'connected');
});
it('shows only supported tools for the selected peer, and keeps common tools available during discovery', () => {
  heartbeat(2, false, 'hammer'); heartbeat(1, true, 'px4');
  useSessionStore.setState({ selectedPeerBySession: { [sid]: 'hammer' } });
  const open = vi.fn(); render(<OverviewToolActions sessionId={sid} onOpenPanel={open} />);
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Parameters', 'Vehicle logs']);
  act(() => useSessionStore.getState().applyMavlinkParams([...radioParameters(), ...tuningParameters()].map(param => ({ ...param, sessionId: sid, peerId: 'hammer' }))));
  fireEvent.click(screen.getByRole('button', { name: 'Tuning' }));
  expect(open).toHaveBeenCalledWith('mavlink-tuning');
  expect(screen.queryByRole('button', { name: 'Shell' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Actuator' })).toBeNull();
  act(() => useSessionStore.setState({ selectedPeerBySession: { [sid]: 'px4' } }));
  expect(screen.getByRole('button', { name: 'Shell' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Tuning' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Radio' })).toBeNull();
});
it('limits a restored Hammer panel to Hammer devices even when a PX4 is also connected', async () => {
  heartbeat(1, true); heartbeat(2, false);
  useSessionStore.getState().applyMavlinkParams(tuningParameters().map(param => ({ ...param, sessionId: sid })));
  render(<HammerDevicePanel sessionId={sid}>{device => <p>{device.source?.key}</p>}</HammerDevicePanel>);
  expect(screen.getByText('local:2/1')).toBeTruthy();
  await waitFor(() => expect(refresh).toHaveBeenCalledWith(sid, undefined, { systemId: 2, componentId: 1, protocol: 'hammer', requestId: expect.any(String) }));
  expect(refresh).toHaveBeenCalledOnce();
});
it('does not send Hammer configuration requests from an old tab when only a PX4 is connected', () => {
  heartbeat(1, true);
  render(<HammerDevicePanel sessionId={sid}>{() => <p>Configuration</p>}</HammerDevicePanel>);
  expect(screen.queryByText('Configuration')).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Open parameters'));
  expect(useSessionStore.getState().activePanelBySession[sid]).toBe('mavlink-params');
});
