import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import ConfirmDialogHost from '@src/components/ui/ConfirmDialogHost';
import { useSessionStore } from '@src/store/useSessionStore';
import { mavlinkParamKey } from '@src/store/session/mavlinkStats';
import { hammerParameters, px4Parameters, rcModeMapParameter } from '../../../fixtures/parameters';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), set: vi.fn(), stop: vi.fn(), metadata: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: bridge.stop }));
vi.mock('@src/data/px4ParameterMetadata', async importOriginal => ({ ...await importOriginal<object>(), loadPx4ParameterMetadataPacks: bridge.metadata }));

function heartbeat(systemId: number, px4 = false, peerId?: string) {
  useSessionStore.getState().applyDecodedMessages([{ sessionId: 'params', peerId, messageName: 'HEARTBEAT', messageKey: `HEARTBEAT/${systemId}/1`, timestampMs: 100,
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
async function hammer() {
  heartbeat(2); useSessionStore.getState().applyMavlinkParams(hammerParameters);
  return renderLoadedPanel();
}
function renderPanel() {
  return render(<StrictMode><MavlinkParameterPanel sessionId="params" /><ConfirmDialogHost /></StrictMode>);
}
async function renderLoadedPanel() {
  const deviceValues = Object.values(useSessionStore.getState().mavlinkParamsBySession.params ?? {});
  bridge.refresh.mockImplementation(async (_session, peerId, target) => {
    const values = deviceValues.filter(param => param.peerId === peerId && param.systemId === target.systemId && param.componentId === target.componentId);
    useSessionStore.getState().applyMavlinkParams(values);
    useSessionStore.getState().applyParameterActivity([{ sessionId: 'params', peerId, systemId: target.systemId, componentId: target.componentId,
      protocol: values[0]?.protocol ?? 'standard', state: 'ready', received: values.length, total: values.length, timestampMs: Date.now() }]);
  });
  await act(async () => { renderPanel(); });
}
it('groups named parents and children, searches descriptions, and keeps metadata out of the toolbar', async () => {
  await hammer();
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
  await hammer();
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
    received: 8, total: 8, parameterId: 120, requestId: payload.requestId, timestampMs: Date.now() }]));
  await screen.findByText('Saved to device');
});
it('shows storage failure separately and can save the same RAM value using a new request', async () => {
  await hammer();
  fireEvent.click(screen.getByRole('button', { name: /control.rate.roll.kp/ }));
  act(() => useSessionStore.getState().applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'storage-error',
    received: 8, total: 8, parameterId: 42, requestId: 'old-write', timestampMs: Date.now(), message: 'FRAM failed' }]));
  expect(screen.getByText('RAM updated · save failed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1].requestId).not.toBe('old-write');
  expect(bridge.set.mock.calls[0][1].value).toBe(0.15);
});
it('prevents incomplete arrays and norm violations before sending a write', async () => {
  await hammer();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search parameters' }), { target: { value: 'orientation' } });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '[0,0,0]' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain('norm');
  expect(bridge.set).not.toHaveBeenCalled();
});
it('uses the same view for PX4 with metadata and keeps the write numeric', async () => {
  heartbeat(1, true); useSessionStore.getState().applyMavlinkParams(px4Parameters);
  await renderLoadedPanel();
  await within(screen.getByRole('navigation', { name: 'Parameter groups' })).findByRole('button', { name: /^Position Control/ });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(bridge.set.mock.calls[0][1]).toMatchObject({ name: 'MPC_XY_VEL_MAX', value: 15, paramType: 'MAV_PARAM_TYPE_REAL32', systemId: 1, componentId: 1 });
});
it('does not apply PX4 metadata to an ordinary MAVLink device with overlapping parameter names', async () => {
  heartbeat(1, false);
  useSessionStore.getState().applyMavlinkParams(px4Parameters);
  await renderLoadedPanel();
  expect(bridge.metadata).not.toHaveBeenCalled();
  const nav = screen.getByRole('navigation', { name: 'Parameter groups' });
  expect(within(nav).getByRole('button', { name: /^Uncategorized/ })).toBeTruthy();
  expect(screen.queryByText('Maximum horizontal speed')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Parameter options' }));
  expect(screen.queryByLabelText('PX4 metadata')).toBeNull();
});
it('uses defined PX4 groups even for a shared name prefix and leaves unknown parameters uncategorized', async () => {
  heartbeat(1, true);
  useSessionStore.getState().applyMavlinkParams([
    { ...px4Parameters[1], name: 'MC_AIRMODE', value: 1 },
    { ...px4Parameters[0], name: 'MC_ROLLRATE_P', value: 0.15 },
    { ...px4Parameters[0], name: 'MC_UNKNOWN_PARAM', value: 0 },
  ]);
  await renderLoadedPanel();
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
  await renderLoadedPanel();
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
it('edits each mode-map element using shared enum choices and saves one complete UINT32 array', async () => {
  heartbeat(2); useSessionStore.getState().applyMavlinkParams([rcModeMapParameter()]);
  await renderLoadedPanel();
  expect(within(screen.getByLabelText('Parameter details')).getByText('[Rate (0), Attitude (1), Altitude (2), Position (3), Onboard (4), Offboard (5)]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const numeric = screen.getByLabelText('Numeric values') as HTMLTextAreaElement;
  expect(screen.getAllByRole('combobox', { name: /^Option \[/ })).toHaveLength(6);
  fireEvent.change(screen.getByLabelText('Option [3]'), { target: { value: '5' } });
  expect(JSON.parse(numeric.value)).toEqual([0, 1, 2, 5, 4, 5]);
  fireEvent.change(numeric, { target: { value: '[5,4,3,2,1,0]' } });
  expect(screen.getAllByRole('combobox', { name: /^Option \[/ }).map(select => (select as HTMLSelectElement).value)).toEqual(['5', '4', '3', '2', '1', '0']);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1]).toMatchObject({ parameterId: 0x702, paramType: 'HAMMER_PARAM_TYPE_3', value: [5, 4, 3, 2, 1, 0] });
});
it('preserves incomplete array text, validates length and bounds, and restores enum defaults', async () => {
  heartbeat(2); useSessionStore.getState().applyMavlinkParams([rcModeMapParameter()]); await renderLoadedPanel();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const numeric = screen.getByLabelText('Numeric values') as HTMLTextAreaElement;
  fireEvent.change(numeric, { target: { value: '[0,' } });
  expect((screen.getByLabelText('Option [0]') as HTMLSelectElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Option [0]'), { target: { value: '5' } });
  expect(numeric.value).toBe('[0,');
  fireEvent.change(numeric, { target: { value: '[0,1]' } }); fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Enter exactly 6 elements.');
  fireEvent.change(numeric, { target: { value: '[6,1,2,3,4,5]' } }); fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Maximum for element 0');
  expect(bridge.set).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
  expect(JSON.parse(numeric.value)).toEqual([0, 1, 2, 3, 4, 5]);
  expect((screen.getByLabelText('Option [0]') as HTMLSelectElement).value).toBe('0');
});
it('keeps UINT64 array enum selections as quoted decimal strings', async () => {
  heartbeat(2);
  const maximum = '18446744073709551615';
  useSessionStore.getState().applyMavlinkParams([{ ...rcModeMapParameter(), paramType: 'HAMMER_PARAM_TYPE_5', elementCount: 2, valueSize: 16,
    value: ['0', maximum], metadata: { values: [{ value: '0', label: 'Disabled' }, { value: maximum, label: 'Maximum' }] } }]);
  await renderLoadedPanel(); fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const numeric = screen.getByLabelText('Numeric values') as HTMLTextAreaElement;
  fireEvent.change(numeric, { target: { value: '["0",18446744073709551615]' } });
  expect((screen.getByLabelText('Option [1]') as HTMLSelectElement).disabled).toBe(true);
  fireEvent.change(numeric, { target: { value: JSON.stringify(['0', maximum]) } });
  fireEvent.change(screen.getByLabelText('Option [0]'), { target: { value: maximum } });
  fireEvent.change(screen.getByLabelText('Option [1]'), { target: { value: '0' } });
  expect(JSON.parse(numeric.value)).toEqual([maximum, '0']);
  fireEvent.click(screen.getByRole('button', { name: 'Save' })); await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1].value).toEqual([maximum, '0']);
});
it('shows invalid enum metadata locally while retaining numeric array editing', async () => {
  heartbeat(2);
  const parameter = rcModeMapParameter();
  parameter.metadata = { ...parameter.metadata, values: undefined, enumError: 'Invalid integer enum definition: control.rc_map.mode_map' };
  useSessionStore.getState().applyMavlinkParams([parameter]); await renderLoadedPanel();
  expect(screen.getByText(/Numeric editing remains available/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.queryByLabelText('Option [0]')).toBeNull();
  fireEvent.change(screen.getByLabelText('New value'), { target: { value: '[1,0,2,3,4,5]' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' })); await waitFor(() => expect(bridge.set).toHaveBeenCalledOnce());
  expect(bridge.set.mock.calls[0][1].value).toEqual([1, 0, 2, 3, 4, 5]);
});
it('reads each selected device once and reuses its values when switching back', async () => {
  heartbeat(1, true); heartbeat(2); useSessionStore.getState().applyMavlinkParams([...px4Parameters, ...hammerParameters]);
  await renderLoadedPanel();
  expect(bridge.refresh).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText('Parameter device'), { target: { value: 'local:2/1' } });
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledWith('params', undefined, { systemId: 2, componentId: 1, protocol: 'auto', requestId: expect.any(String) }));
  expect(bridge.refresh).toHaveBeenCalledTimes(2);
  expect(useSessionStore.getState().mavlinkParamsBySession.params[mavlinkParamKey(px4Parameters[0])]).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Parameter device'), { target: { value: 'local:1/1' } });
  expect(bridge.refresh).toHaveBeenCalledTimes(2);
});
it.each([false, true])('waits for a heartbeat, then reads once even in StrictMode (PX4=%s)', async px4 => {
  renderPanel();
  expect(bridge.refresh).not.toHaveBeenCalled();
  act(() => heartbeat(1, px4));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledOnce());
  expect(bridge.refresh).toHaveBeenCalledWith('params', undefined, { systemId: 1, componentId: 1, protocol: 'auto', requestId: expect.any(String) });
  act(() => heartbeat(1, px4));
  fireEvent.change(screen.getByLabelText('Search parameters'), { target: { value: 'test' } });
  expect(bridge.refresh).toHaveBeenCalledOnce();
});
it('waits for a live connection and requests again after reconnecting', async () => {
  useSessionStore.getState().setSessionStatusLocally('params', 'idle');
  heartbeat(1, true);
  renderPanel();
  expect(bridge.refresh).not.toHaveBeenCalled();
  act(() => useSessionStore.getState().setSessionStatusLocally('params', 'connected'));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledOnce());
  act(() => useSessionStore.getState().applySessionStatus({ sessionId: 'params', status: 'connecting' }));
  act(() => useSessionStore.getState().applySessionStatus({ sessionId: 'params', status: 'connected' }));
  expect(bridge.refresh).toHaveBeenCalledOnce();
  act(() => heartbeat(1, true));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledTimes(2));
});
it('uses an existing download when entering and does not start it again on completion', async () => {
  heartbeat(1, true);
  const activity = { sessionId: 'params', systemId: 1, componentId: 1, protocol: 'standard' as const, received: 0, total: 2, timestampMs: 100 };
  useSessionStore.getState().applyParameterActivity([{ ...activity, state: 'loading' }]);
  const panel = renderPanel();
  expect(bridge.refresh).not.toHaveBeenCalled();
  act(() => useSessionStore.getState().applyParameterActivity([{ ...activity, state: 'ready', received: 2, timestampMs: 101 }]));
  expect(bridge.refresh).not.toHaveBeenCalled();
  panel.unmount();
  renderPanel();
  expect(bridge.refresh).not.toHaveBeenCalled();
});
it('waits for another device on the same link to finish before requesting the selected device', async () => {
  heartbeat(1, true); heartbeat(2);
  const activity = { sessionId: 'params', systemId: 1, componentId: 1, protocol: 'standard' as const, received: 0, total: 2, timestampMs: 100 };
  useSessionStore.getState().applyParameterActivity([{ ...activity, state: 'loading' }]);
  renderPanel();
  fireEvent.change(screen.getByLabelText('Parameter device'), { target: { value: 'local:2/1' } });
  expect(bridge.refresh).not.toHaveBeenCalled();
  act(() => useSessionStore.getState().applyParameterActivity([{ ...activity, state: 'ready', received: 2, timestampMs: 101 }]));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledOnce());
  expect(bridge.refresh.mock.calls[0][2].systemId).toBe(2);
});
it('does not loop after a failed request and still supports manual refresh', async () => {
  bridge.refresh.mockRejectedValueOnce(new Error('Device unavailable'));
  heartbeat(1, true); renderPanel();
  await waitFor(() => expect(useSessionStore.getState().workspaceErrorsBySession.params).toContain('Device unavailable'));
  act(() => heartbeat(1, true));
  expect(bridge.refresh).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledTimes(2));
});
it('does not duplicate the command if the panel reopens before native progress arrives', async () => {
  let finish!: () => void;
  bridge.refresh.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  heartbeat(1, true);
  const panel = renderPanel();
  expect(bridge.refresh).toHaveBeenCalledOnce();
  panel.unmount();
  renderPanel();
  expect(bridge.refresh).toHaveBeenCalledOnce();
  await act(async () => { finish(); });
  expect(bridge.refresh).toHaveBeenCalledOnce();
});
it('waits for a disconnected peer and targets that peer when it returns', async () => {
  const peer = { peerId: 'device-a', peerAddr: '127.0.0.1:6000', connected: false, connectedAtMs: 1, rxBytes: 0, txBytes: 0 };
  useSessionStore.getState().applySessionPeers('params', [peer]);
  heartbeat(2, false, peer.peerId);
  renderPanel();
  expect(bridge.refresh).not.toHaveBeenCalled();
  act(() => useSessionStore.getState().applySessionPeers('params', [{ ...peer, connected: true }]));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledOnce());
  expect(bridge.refresh).toHaveBeenCalledWith('params', peer.peerId, { systemId: 2, componentId: 1, protocol: 'auto', requestId: expect.any(String) });
  act(() => useSessionStore.getState().applySessionPeers('params', [peer]));
  expect(useSessionStore.getState().parameterActivityBySession.params['device-a:2/1'].state).toBe('error');
  act(() => useSessionStore.getState().applySessionPeers('params', [{ ...peer, connected: true }]));
  await waitFor(() => expect(bridge.refresh).toHaveBeenCalledTimes(2));
});

it('shows metadata and snapshot byte progress while complete parameters are still pending', () => {
  heartbeat(2);
  const activity = { sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer' as const,
    state: 'loading' as const, received: 0, total: 234, timestampMs: 100 };
  useSessionStore.getState().applyParameterActivity([{ ...activity, transfer: { phase: 'metadata', receivedBytes: 224, totalBytes: 448 } }]);
  renderPanel();
  expect(screen.getByText('Reading definitions…')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50');
  act(() => useSessionStore.getState().applyParameterActivity([{ ...activity, timestampMs: 101, transfer: { phase: 'values', receivedBytes: 100, totalBytes: 1000 } }]));
  expect(screen.getByText('Reading values…')).toBeTruthy();
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('10');
  expect(bridge.refresh).not.toHaveBeenCalled();
});
