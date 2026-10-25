import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HammerTuningPanel from '@src/components/session/mavlink/hammer/HammerTuningPanel';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import { useSessionStore } from '@src/store/useSessionStore';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { tuningDefinitions, tuningParameters } from '../../../../fixtures/tuning';
import { radioHeartbeat } from '../../../../fixtures/radio';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn(), cancel: vi.fn(), set: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, saveParameterBatch: bridge.save, cancelParameterBatch: bridge.cancel,
  setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: vi.fn() }));
const sid = 'tuning', target = 'local:2/1';
let records = tuningParameters();
const record = (name: string) => records.find(record => record.name === name)!;
const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveButton = () => screen.getByText('Save changes') as HTMLButtonElement;
const draft = () => useSessionStore.getState().tuningConfigurationBySession[sid].targets[target];
beforeEach(() => {
  vi.clearAllMocks(); records = tuningParameters();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  store.setSessionStatusLocally(sid, 'connected'); store.applyDecodedMessages([radioHeartbeat(sid, true)]);
  useSessionStore.getState().applyParameterDefinitions([tuningDefinitions()]);
  bridge.save.mockResolvedValue(undefined); bridge.cancel.mockResolvedValue(undefined);
  bridge.refresh.mockImplementation(async () => {
    store.applyMavlinkParams(records); store.applyParameterDefinitions([tuningDefinitions()]);
    store.applyParameterActivity([{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }]);
  });
});
afterEach(() => vi.unstubAllGlobals());
async function open() {
  const result = render(<HammerTuningPanel sessionId={sid} />);
  await waitFor(() => expect(document.querySelector('.tuning-workspace input:not(:disabled)')).not.toBeNull());
  return result;
}
function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession[sid][target];
  act(() => useSessionStore.getState().applyParameterBatches([{ ...current, timestampMs: Date.now(), ...patch }]));
}
it('opens the three basic sections and permits tuning while armed without exposing advanced controls', async () => {
  await open(); expect(bridge.refresh).toHaveBeenCalledOnce();
  expect(screen.getByRole('table', { name: 'Attitude and angular rate gains' })).toBeTruthy();
  expect(screen.getAllByRole('textbox')).toHaveLength(13);
  expect(screen.queryByLabelText(/Attitude I/)).toBeNull(); expect(screen.queryByText('Advanced')).toBeNull();
  edit('Roll Angular rate P', '1.5'); expect(saveButton().disabled).toBe(false);
  expect(bridge.save).not.toHaveBeenCalled();
  fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][3]).toHaveLength(17);
  expect(bridge.save.mock.calls[0][4]).toEqual([{ parameterId: record('control.pid.rate_kp').parameterId, value: [1.5, 2, 3] }]);
  expect(bridge.save.mock.calls[0][5]).toBe('control-schema-1'); expect(bridge.save.mock.calls[0][6]).toBe('tuning');
  expect(screen.queryByText('Confirm')).toBeNull();
});
it('keeps local XYZ and body axes distinct and writes complete arrays without converting gain values', async () => {
  await open(); edit('Yaw Attitude P', '3.25');
  fireEvent.click(screen.getByText('Position & velocity', { selector: 'button' }));
  expect(screen.getByText('Local XYZ · Z up')).toBeTruthy(); expect(screen.queryByLabelText(/Position I/)).toBeNull();
  edit('Z Position P', '1.25'); edit('X Velocity D', '.2');
  expect(draft().edits[record('control.pid.attitude_kp').parameterId!]).toEqual([4, 4, 3.25]);
  expect(draft().edits[record('control.pid.position_kp').parameterId!]).toEqual([1, 1, 1.25]);
  expect(draft().edits[record('control.pid.velocity_kd').parameterId!]).toEqual([.2, 0, 0]);
  fireEvent.click(screen.getByText('Attitude & rates')); expect((screen.getByLabelText('Yaw Attitude P') as HTMLInputElement).value).toBe('3.25');
});
it('converts physical angles and normalized thrust only, using device bounds in display units', async () => {
  await open(); fireEvent.click(screen.getByText('Thrust & limits'));
  expect((screen.getByLabelText('Gravity compensation thrust') as HTMLInputElement).value).toBe('50');
  expect(screen.getByLabelText('Body angular rate').closest('label')!.title).toContain('859.436');
  edit('Body angular rate', '180'); edit('Underactuated tilt', '30'); edit('Gravity compensation thrust', '55');
  edit('Rate controller output', '12'); edit('I term output', '3');
  expect(draft().edits[record('control.limit.max_rate').parameterId!]).toBe(Math.PI);
  expect(draft().edits[record('control.limit.max_tilt').parameterId!]).toBeCloseTo(Math.PI / 6);
  expect(draft().edits[record('control.hover_thrust').parameterId!]).toBe(.55);
  expect(draft().edits[record('control.limit.max_torque').parameterId!]).toBe(12);
  expect(screen.queryByText('N·m')).toBeNull();
  expect(screen.getAllByLabelText('I term output')).toHaveLength(1);
});
it('preserves incomplete input and rejects out-of-range edits before sending anything', async () => {
  await open(); await userEvent.clear(screen.getByLabelText('Roll Angular rate P'));
  expect(saveButton().disabled).toBe(true);
  await userEvent.type(screen.getByLabelText('Roll Angular rate P'), '1.25');
  expect((screen.getByLabelText('Roll Angular rate P') as HTMLInputElement).value).toBe('1.25');
  edit('Rate D filter', '201'); expect(saveButton().disabled).toBe(true);
  edit('Rate D filter', '30'); expect(saveButton().disabled).toBe(false); expect(bridge.save).not.toHaveBeenCalled();
});
it('uses discovered IDs and disables only missing, read-only or incompatible definitions', async () => {
  records = records.filter(param => param.name !== 'control.pid.rate_kd').map(param => ({ ...param, parameterId: param.parameterId! + 100 }));
  record('control.pid.rate_ki').metadata!.readOnly = true;
  record('control.pid.attitude_kp').elementCount = 1;
  await open();
  expect((screen.getByLabelText('Roll Angular rate D') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText('Roll Angular rate I') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText('Roll Attitude P') as HTMLInputElement).disabled).toBe(true);
  edit('Roll Angular rate P', '2'); fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][4][0].parameterId).toBe(record('control.pid.rate_kp').parameterId);
});
it('keeps drafts and saves across navigation, and never starts a parallel parameter read', async () => {
  const panel = await open(); fireEvent.click(screen.getByText('Position & velocity', { selector: 'button' })); edit('Z Velocity P', '2.5');
  fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  panel.rerender(<MavlinkParameterPanel sessionId={sid} />); await screen.findByLabelText('Search parameters');
  expect((screen.getByText('Refresh') as HTMLButtonElement).disabled).toBe(true); expect(bridge.refresh).toHaveBeenCalledOnce();
  panel.rerender(<HammerTuningPanel sessionId={sid} />); await screen.findByLabelText('Z Velocity P');
  expect(screen.getByText('Checking current values…')).toBeTruthy(); expect((screen.getByLabelText('Z Velocity P') as HTMLInputElement).value).toBe('2.5');
  fireEvent.click(screen.getByText('Stop saving')); expect(bridge.cancel).toHaveBeenCalledWith(sid, undefined, expect.any(String));
});
it('keeps failed persistence writes retryable even if the device RAM matches them', async () => {
  await open(); edit('Roll Angular rate P', '1.5'); edit('Yaw Attitude P', '3');
  fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const current = useSessionStore.getState().parameterBatchesBySession[sid][target];
  records = records.map(param => param.name === 'control.pid.rate_kp' ? { ...param, value: [1.5, 2, 3] } : param.name === 'control.pid.attitude_kp' ? { ...param, value: [4, 4, 3] } : param);
  act(() => useSessionStore.getState().applyMavlinkParams(records));
  progress({ state: 'failed', items: current.items.map(item => ({ ...item, state: item.name === 'control.pid.rate_kp' ? 'saved' : 'storage-error', message: item.name === 'control.pid.attitude_kp' ? 'FRAM save failed' : undefined })) });
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  expect(draft().edits).toEqual({ [record('control.pid.attitude_kp').parameterId!]: [4, 4, 3] });
  fireEvent.click(screen.getByLabelText('Tuning configuration changes')); expect(screen.getByText('FRAM save failed')).toBeTruthy();
  fireEvent.pointerDown(document.body); fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledTimes(2));
  expect(bridge.save.mock.calls[1][2]).not.toBe(bridge.save.mock.calls[0][2]);
  expect(bridge.save.mock.calls[1][4]).toEqual([{ parameterId: record('control.pid.attitude_kp').parameterId, value: [4, 4, 3] }]);
});
it('blocks stale heartbeats and metadata changes, and exposes conflicts before retrying a save', async () => {
  await open(); edit('Roll Angular rate P', '1.5');
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...record('control.pid.rate_kp'), value: [2, 2, 3] }]));
  expect(saveButton().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Tuning configuration changes')); fireEvent.click(screen.getByText('Keep my edit')); fireEvent.pointerDown(document.body);
  expect(saveButton().disabled).toBe(false);
  act(() => useSessionStore.getState().applyDecodedMessages([{ ...radioHeartbeat(sid, true), timestampMs: Date.now() - 5000 }]));
  expect(saveButton().disabled).toBe(true);
  act(() => useSessionStore.getState().applyDecodedMessages([radioHeartbeat(sid, true)])); expect(saveButton().disabled).toBe(false);
  act(() => useSessionStore.getState().applyParameterDefinitions([{ ...tuningDefinitions(), metadataHash: 'new-schema' }]));
  expect(saveButton().disabled).toBe(true); fireEvent.click(screen.getByText('Discard local changes'));
  expect(draft().edits).toEqual({}); expect((screen.getByLabelText('Roll Angular rate P') as HTMLInputElement).value).toBe('2');
});
