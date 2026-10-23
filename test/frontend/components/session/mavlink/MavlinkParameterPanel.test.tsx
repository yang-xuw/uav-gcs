import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import ConfirmDialogHost from '@src/components/ui/ConfirmDialogHost';
import { useSessionStore } from '@src/store/useSessionStore';
import { mavlinkParamKey } from '@src/store/session/mavlinkStats';
import { hammerParameters, px4Parameters } from '../../../fixtures/parameters';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), set: vi.fn(), stop: vi.fn(), metadata: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: bridge.stop }));
vi.mock('@src/data/px4ParameterMetadata', async importOriginal => ({ ...await importOriginal<object>(), loadPx4ParameterMetadataPacks: bridge.metadata }));

function heartbeat(systemId: number, px4 = false) {
  useSessionStore.getState().applyDecodedMessages([{ sessionId: 'params', messageName: 'HEARTBEAT', messageKey: `HEARTBEAT/${systemId}/1`, timestampMs: 100,
    fields: [{ kind: 'string', key: 'autopilot', value: px4 ? 'MAV_AUTOPILOT_PX4' : 'MAV_AUTOPILOT_GENERIC' }],
    meta: { systemId, componentId: 1, messageId: 0, packetSequence: 1 } }]);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  bridge.refresh.mockResolvedValue(undefined); bridge.set.mockResolvedValue(undefined); bridge.stop.mockResolvedValue(undefined);
  bridge.metadata.mockResolvedValue([{ id: 'test', version: '1.17', label: 'PX4 v1.17', params: {
    MPC_XY_VEL_MAX: { name: 'MPC_XY_VEL_MAX', group: 'Position Control', summary: 'Maximum horizontal speed', unit: 'm/s', defaultValue: 12, min: 0, max: 30 },
    SYS_AUTOSTART: { name: 'SYS_AUTOSTART', group: 'System', summary: 'Airframe configuration' },
    MC_AIRMODE: { name: 'MC_AIRMODE', group: 'Mixer Output', summary: 'Airmode', defaultValue: 0,
      values: [{ value: 0, label: 'Disabled' }, { value: 1, label: 'Roll/Pitch' }, { value: 2, label: 'Roll/Pitch/Yaw' }] },
    MC_ROLLRATE_P: { name: 'MC_ROLLRATE_P', group: 'Multicopter Rate Control', summary: 'Roll rate P gain' },
  } }]);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 'params', name: 'Flight controller', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
  useSessionStore.getState().setSessionStatusLocally('params', 'connected');
});
function hammer() {
  heartbeat(2); useSessionStore.getState().applyMavlinkParams(hammerParameters);
  return renderPanel();
}
function renderPanel() {
  return render(<><MavlinkParameterPanel sessionId="params" /><ConfirmDialogHost /></>);
}
it('groups named parents and children, searches descriptions, and keeps metadata out of the toolbar', async () => {
  hammer();
  const nav = screen.getByRole('navigation', { name: 'Parameter groups' });
  expect(within(nav).getByRole('button', { name: /^control/ })).toBeTruthy();
  expect(within(nav).getByRole('button', { name: /^roll/ })).toBeTruthy();
  fireEvent.click(within(nav).getByRole('button', { name: /^roll/ }));
  expect(screen.queryByRole('button', { name: /control.rate.pitch.kp/ })).toBeNull();
  expect(screen.getByRole('button', { name: /control.rate.roll.kp/ })).toBeTruthy();
  expect(bridge.metadata).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Parameter protocol')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Parameter options' }));
  expect(screen.getByLabelText('Parameter protocol')).toBeTruthy();
});
it('edits and transmits an exact uint64 string and waits for explicit save acknowledgement', async () => {
  hammer();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search parameters' }), { target: { value: 'serial' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '18446744073709551614' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  const payload = bridge.set.mock.calls[0][1];
  expect(payload).toMatchObject({ value: '18446744073709551614', parameterId: 120, protocol: 'hammer', systemId: 2, componentId: 1 });
  const param = hammerParameters.find(param => param.parameterId === 120)!;
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...param, value: payload.value, timestampMs: 120 }]));
  expect(screen.getByText('Waiting for confirmation…')).toBeTruthy();
  expect(screen.queryByText('Saved to device')).toBeNull();
  act(() => useSessionStore.getState().applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'saved',
    received: 8, total: 8, parameterId: 120, requestId: payload.requestId, timestampMs: 121 }]));
  await screen.findByText('Saved to device');
});
it('shows storage failure separately and can save the same RAM value using a new request', async () => {
  hammer();
  fireEvent.click(screen.getByRole('button', { name: /control.rate.roll.kp/ }));
  act(() => useSessionStore.getState().applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'storage-error',
    received: 8, total: 8, parameterId: 42, requestId: 'old-write', timestampMs: 120, message: 'FRAM failed' }]));
  expect(screen.getByText('RAM updated · save failed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1].requestId).not.toBe('old-write');
  expect(bridge.set.mock.calls[0][1].value).toBe(0.15);
});
it('prevents incomplete arrays and norm violations before sending a write', async () => {
  hammer();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search parameters' }), { target: { value: 'orientation' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '[0,0,0]' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain('norm');
  expect(bridge.set).not.toHaveBeenCalled();
});
it('uses the same view for PX4 with metadata and keeps the write numeric', async () => {
  heartbeat(1, true); useSessionStore.getState().applyMavlinkParams(px4Parameters);
  renderPanel();
  await within(screen.getByRole('navigation', { name: 'Parameter groups' })).findByRole('button', { name: /^Position Control/ });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(bridge.set.mock.calls[0][1]).toMatchObject({ name: 'MPC_XY_VEL_MAX', value: 15, paramType: 'MAV_PARAM_TYPE_REAL32', systemId: 1, componentId: 1 });
});
it('uses defined PX4 groups even for a shared name prefix and leaves unknown parameters uncategorized', async () => {
  heartbeat(1, true);
  useSessionStore.getState().applyMavlinkParams([
    { ...px4Parameters[1], name: 'MC_AIRMODE', value: 1 },
    { ...px4Parameters[0], name: 'MC_ROLLRATE_P', value: 0.15 },
    { ...px4Parameters[0], name: 'MC_UNKNOWN_PARAM', value: 0 },
  ]);
  renderPanel();
  const nav = screen.getByRole('navigation', { name: 'Parameter groups' });
  await within(nav).findByRole('button', { name: /^Mixer Output/ });
  expect(within(nav).getByRole('button', { name: /^Multicopter Rate Control/ })).toBeTruthy();
  expect(within(nav).queryByRole('button', { name: /^Multicopter\s+3$/ })).toBeNull();
  fireEvent.click(within(nav).getByRole('button', { name: /^Uncategorized/ }));
  expect(screen.getByRole('button', { name: /MC_UNKNOWN_PARAM/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /MC_AIRMODE/ })).toBeNull();
});
it('keeps enum selection and numeric input in sync and saves either directly', async () => {
  heartbeat(1, true);
  const param = { ...px4Parameters[1], name: 'MC_AIRMODE', value: 1 };
  useSessionStore.getState().applyMavlinkParams([param]);
  renderPanel();
  await within(screen.getByRole('navigation', { name: 'Parameter groups' })).findByRole('button', { name: /^Mixer Output/ });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const option = screen.getByRole('combobox', { name: 'Option' }) as HTMLSelectElement;
  const numeric = screen.getByLabelText('Numeric value') as HTMLTextAreaElement;
  expect(option.value).toBe('1');
  expect(numeric.value).toBe('1');
  fireEvent.change(numeric, { target: { value: '' } });
  expect(option.value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
  expect(option.value).toBe('0');
  expect(numeric.value).toBe('0');
  fireEvent.change(option, { target: { value: '2' } });
  expect(numeric.value).toBe('2');
  expect(bridge.set).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1]).toMatchObject({ name: 'MC_AIRMODE', value: 2, paramType: 'MAV_PARAM_TYPE_INT32' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...param, value: 2, timestampMs: 110 }]));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Numeric value'), { target: { value: '3' } });
  expect((screen.getByRole('combobox', { name: 'Option' }) as HTMLSelectElement).value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledTimes(2));
  expect(bridge.set.mock.calls[1][1].value).toBe(3);
});
it('refreshes the selected device and preserves cached parameters from other sources', async () => {
  heartbeat(1, true); heartbeat(2); useSessionStore.getState().applyMavlinkParams([...px4Parameters, ...hammerParameters]);
  renderPanel();
  fireEvent.change(screen.getByLabelText('Parameter device'), { target: { value: 'local:2/1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith('params', undefined, { systemId: 2, componentId: 1, protocol: 'auto' }));
  expect(useSessionStore.getState().mavlinkParamsBySession.params[mavlinkParamKey(px4Parameters[0])]).toBeTruthy();
});
