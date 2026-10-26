import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HammerRadioPanel from '@src/components/session/mavlink/hammer/HammerRadioPanel';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import { useSessionStore } from '@src/store/useSessionStore';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { radioChannels, radioDefinitions, radioHeartbeat, radioParameters } from '../../../../fixtures/radio';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn(), cancel: vi.fn(), set: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, saveParameterBatch: bridge.save, cancelParameterBatch: bridge.cancel,
  setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: vi.fn() }));
let records = radioParameters();
const target = 'local:2/1';
const record = (name: string) => records.find(record => record.name === name)!;
const select = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveButton = () => screen.getByText('Save changes') as HTMLButtonElement;
const draft = () => useSessionStore.getState().radioConfigurationBySession.radio.targets[target];
beforeEach(() => {
  vi.clearAllMocks(); records = radioParameters();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 'radio', name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  useSessionStore.getState().setSessionStatusLocally('radio', 'connected');
  useSessionStore.getState().applyDecodedMessages([radioHeartbeat(), radioChannels()]);
  useSessionStore.getState().applyParameterDefinitions([radioDefinitions()]);
  bridge.save.mockResolvedValue(undefined); bridge.cancel.mockResolvedValue(undefined);
  bridge.refresh.mockImplementation(async () => {
    const store = useSessionStore.getState(); store.applyMavlinkParams(records); store.applyParameterDefinitions([radioDefinitions()]);
    store.applyParameterActivity([{ sessionId: 'radio', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }]);
  });
});
afterEach(() => vi.unstubAllGlobals());
async function open() {
  const result = render(<HammerRadioPanel sessionId="radio" />);
  await waitFor(() => expect(document.querySelector('.radio-editor select:not(:disabled), .radio-editor input:not([type="range"]):not(:disabled)')).not.toBeNull());
  return result;
}
function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession.radio[target];
  act(() => useSessionStore.getState().applyParameterBatches([{ ...current, timestampMs: Date.now(), ...patch }]));
}
it('automatically reads current values and renders raw inputs without applying yaw conversion', async () => {
  await open(); expect(bridge.refresh).toHaveBeenCalledOnce();
  expect((screen.getByLabelText('Roll channel') as HTMLSelectElement).value).toBe('1');
  const inputs = radioChannels(); inputs.fields.find(field => field.key === 'chan4_raw')!.value = 1756;
  act(() => useSessionStore.getState().applyDecodedMessages([inputs]));
  expect(screen.getByLabelText('Yaw input').textContent).toBe('1756');
  expect(screen.getByLabelText('CH4 raw input').textContent).toBe('1756');
  expect(saveButton().disabled).toBe(true);
});
it('allows shared channel mappings and disabled optional inputs, and saves only edits using discovered IDs', async () => {
  await open(); select('Roll channel', '2'); select('Emergency stop channel', '0');
  expect(screen.getByText('Emergency stop', { selector: 'label' }).textContent).toBe('Emergency stop');
  expect(screen.getByLabelText('Roll shares its channel')).toBeTruthy();
  expect(saveButton().disabled).toBe(false); fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const [sessionId, source, batchId, baseline, writes, hash] = bridge.save.mock.calls[0];
  expect(sessionId).toBe('radio'); expect(source).toMatchObject({ systemId: 2, componentId: 1 }); expect(batchId).toBeTruthy();
  expect(baseline).toHaveLength(records.length); expect(hash).toBe('radio-schema-1');
  expect(writes).toEqual([{ parameterId: record('rc.roll').parameterId, value: 2 }, { parameterId: record('rc.kill').parameterId, value: 0 }]);
  expect(screen.queryByText('Confirm')).toBeNull();
});
it('preserves six custom bins when switching editors and writes the complete array after an explicit group edit', async () => {
  record('rc.mode_map').value = [0, 1, 2, 3, 4, 5];
  await open(); fireEvent.click(screen.getByText('Flight modes', { selector: 'button' }));
  expect(screen.getByLabelText('Bin 1 mode')).toBeTruthy();
  fireEvent.click(screen.getByText('3 positions'));
  expect((screen.getByLabelText('Low mode') as HTMLSelectElement).value).toBe(''); expect(draft().edits).toEqual({});
  select('Low mode', '1');
  expect(draft().edits[record('rc.mode_map').parameterId!]).toEqual([1, 1, 1, 3, 4, 5]);
  fireEvent.click(screen.getByText('6 bins')); select('Bin 5 mode', '2');
  fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][4]).toEqual([{ parameterId: record('rc.mode_map').parameterId, value: [1, 1, 1, 3, 2, 5] }]);
});
it('uses firmware enum labels and permits numeric editing when optional enum metadata is missing', async () => {
  record('rc.mode_map').metadata!.values![1].label = 'Firmware attitude';
  const panel = await open(); fireEvent.click(screen.getByText('Flight modes', { selector: 'button' }));
  expect(screen.getAllByText('Firmware attitude', { selector: 'option' })).toHaveLength(3);
  panel.unmount(); delete record('rc.mode_map').metadata!.values;
  await open();
  await userEvent.clear(screen.getByLabelText('Low mode')); await userEvent.type(screen.getByLabelText('Low mode'), '4');
  expect(draft().edits[record('rc.mode_map').parameterId!]).toEqual([4, 4, 4, 2, 2, 3]);
});
it('converts degree rates and percentage deadband while keeping native units and complete arrays for SET', async () => {
  await open(); fireEvent.click(screen.getByText('Tilt controls'));
  fireEvent.change(screen.getByLabelText('Roll rate limit'), { target: { value: '90' } });
  expect(draft().edits[record('control.attitude.tilt_rate').parameterId!]).toEqual([Math.PI / 2, .5]);
  fireEvent.click(screen.getByLabelText('Receiver settings'));
  await userEvent.clear(screen.getByLabelText('Centered input deadband'));
  await userEvent.type(screen.getByLabelText('Centered input deadband'), '7.5');
  expect(draft().edits[record('rc.deadband').parameterId!]).toBe(.075);
  fireEvent.pointerDown(document.body); fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][4]).toContainEqual({ parameterId: record('control.attitude.tilt_rate').parameterId, value: [Math.PI / 2, .5] });
});
it('retains incomplete input without writing invalid or out-of-range values', async () => {
  await open(); fireEvent.click(screen.getByText('Tilt controls'));
  await userEvent.clear(screen.getByLabelText('Roll rate limit'));
  expect(saveButton().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Roll rate limit'), { target: { value: '400' } });
  expect(saveButton().disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Roll rate limit'), { target: { value: '90' } });
  expect(saveButton().disabled).toBe(false); expect(bridge.save).not.toHaveBeenCalled();
});
it('configures the reset switch as an optional channel and saves its discovered ID after an explicit save', async () => {
  record('rc.tilt.reset').parameterId = 0x7abc;
  record('rc.tilt.reset').value = 12;
  await open();
  fireEvent.click(screen.getByText('Tilt controls'));
  const reset = screen.getByLabelText('Reset Roll / Pitch channel') as HTMLSelectElement;
  expect(reset.value).toBe('12');
  select('Reset Roll / Pitch channel', '10');
  expect(screen.getByLabelText('Reset Roll / Pitch shares its channel')).toBeTruthy();
  expect(screen.getByLabelText('Reset Roll / Pitch input').textContent).toBe('988');
  select('Reset Roll / Pitch channel', '0');
  expect(screen.queryByLabelText('Reset Roll / Pitch input')).toBeNull();
  expect(bridge.save).not.toHaveBeenCalled();
  fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][4]).toEqual([{ parameterId: 0x7abc, value: 0 }]);
});
it('retains a reset-channel draft across page navigation and confirms only verified saves', async () => {
  const panel = await open();
  fireEvent.click(screen.getByText('Tilt controls'));
  select('Reset Roll / Pitch channel', '12');
  panel.unmount();
  await open();
  expect((screen.getByLabelText('Reset Roll / Pitch channel') as HTMLSelectElement).value).toBe('12');
  fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const reset = record('rc.tilt.reset');
  expect(bridge.save.mock.calls[0][4]).toEqual([{ parameterId: reset.parameterId, value: 12 }]);
  const batch = useSessionStore.getState().parameterBatchesBySession.radio[target];
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...reset, value: 12 }]));
  expect(draft().edits[reset.parameterId!]).toBe(12);
  progress({ state: 'complete', items: batch.items.map(item => ({ ...item, state: 'verified' })) });
  await waitFor(() => expect(draft().edits).toEqual({}));
});
it('disables only tilt reset on older firmware or when its metadata marks it read-only', async () => {
  records = records.filter(param => param.name !== 'rc.tilt.reset');
  const panel = await open();
  fireEvent.click(screen.getByText('Tilt controls'));
  expect(screen.getByLabelText('Reset Roll / Pitch channel')).toHaveProperty('disabled', true);
  expect(screen.getByText('Not supported by this firmware')).toBeTruthy();
  expect(screen.getByLabelText('Roll increment channel')).toHaveProperty('disabled', false);
  panel.unmount();
  const readOnly = radioParameters().find(param => param.name === 'rc.tilt.reset')!;
  readOnly.metadata = { ...readOnly.metadata, readOnly: true };
  act(() => useSessionStore.getState().applyMavlinkParams([readOnly]));
  await open();
  expect(screen.getByLabelText('Reset Roll / Pitch channel')).toHaveProperty('disabled', true);
  expect(screen.getByLabelText('Reset Roll / Pitch channel')).toHaveProperty('title', 'Read-only parameter');
  select('Roll increment channel', '12');
  expect(saveButton().disabled).toBe(false);
  expect(bridge.save).not.toHaveBeenCalled();
});
it('does not invent absent parameters and keeps other supported controls usable', async () => {
  records = records.filter(param => param.name !== 'rc.kill');
  await open(); expect((screen.getByLabelText('Emergency stop channel') as HTMLSelectElement).disabled).toBe(true);
  expect(screen.getByText('Not supported by this firmware')).toBeTruthy();
  select('Roll channel', '12'); fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][3]).toHaveLength(records.length);
});
it('disables editing while armed or when heartbeat information is stale', async () => {
  await open(); select('Roll channel', '12');
  act(() => useSessionStore.getState().applyDecodedMessages([radioHeartbeat('radio', true)]));
  expect((screen.getByLabelText('Roll channel') as HTMLSelectElement).disabled).toBe(true); expect(saveButton().disabled).toBe(true);
  act(() => useSessionStore.getState().applyDecodedMessages([{ ...radioHeartbeat(), timestampMs: Date.now() - 5000 }]));
  expect(saveButton().disabled).toBe(true);
  act(() => useSessionStore.getState().applyDecodedMessages([radioHeartbeat()]));
  expect(saveButton().disabled).toBe(false);
});
it('shows no input for invalid, stale or disconnected telemetry and scopes peer input', async () => {
  await open();
  act(() => useSessionStore.getState().applyDecodedMessages([radioChannels('radio', [65535, 0])]));
  expect(screen.getByLabelText('CH1 raw input').textContent).toBe('—');
  const other = { ...radioChannels('radio', [1900]), peerId: 'peer-b', messageKey: 'RC_CHANNELS/2/1/peer-b' };
  act(() => useSessionStore.getState().applyDecodedMessages([other]));
  expect(screen.getByLabelText('CH1 raw input').textContent).toBe('—');
  act(() => useSessionStore.getState().applyDecodedMessages([{ ...radioChannels(), timestampMs: Date.now() - 2000 }]));
  expect(screen.getByText('Telemetry stale')).toBeTruthy();
  act(() => useSessionStore.getState().applySessionStatus({ sessionId: 'radio', status: 'idle' }));
  expect(screen.getByText('Disconnected')).toBeTruthy(); expect(screen.getByLabelText('CH1 raw input').textContent).toBe('—');
});
it('keeps drafts and active saves across page navigation without issuing a parallel refresh', async () => {
  const panel = await open(); select('Roll channel', '12');
  fireEvent.click(screen.getByText('Tilt controls')); fireEvent.click(saveButton());
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  panel.rerender(<MavlinkParameterPanel sessionId="radio" />); await screen.findByLabelText('Search parameters');
  expect((screen.getByText('Refresh') as HTMLButtonElement).disabled).toBe(true); expect(bridge.refresh).toHaveBeenCalledOnce();
  panel.rerender(<HammerRadioPanel sessionId="radio" />);
  await screen.findByLabelText('Roll increment channel');
  expect(screen.getByText('Checking current values…')).toBeTruthy(); expect(draft().edits[record('rc.roll').parameterId!]).toBe(12);
  fireEvent.click(screen.getByText('Stop saving')); expect(bridge.cancel).toHaveBeenCalledWith('radio', undefined, expect.any(String));
});
it('keeps storage failures retryable, reports failed fields and marks saved receiver port changes for restart', async () => {
  await open(); select('Roll channel', '12'); fireEvent.click(screen.getByLabelText('Receiver settings')); select('Receiver port', '2');
  fireEvent.pointerDown(document.body); fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const current = useSessionStore.getState().parameterBatchesBySession.radio[target];
  expect(current.items.map(item => item.name)).toEqual(['rc.roll', 'rc.port']);
  records = records.map(param => param.name === 'rc.roll' ? { ...param, value: 12 } : param.name === 'rc.port' ? { ...param, value: 2 } : param);
  act(() => useSessionStore.getState().applyMavlinkParams(records));
  progress({ state: 'failed', items: current.items.map(item => ({ ...item, state: item.name === 'rc.port' ? 'saved' : 'storage-error', message: item.name === 'rc.roll' ? 'RAM updated; FRAM save failed' : undefined })) });
  await waitFor(() => expect({ disabled: saveButton().disabled, reason: saveButton().title }).toEqual({ disabled: false, reason: 'Save changed parameters' }));
  expect(draft().edits).toEqual({ [record('rc.roll').parameterId!]: 12 });
  expect(screen.getByText('Receiver settings require restart')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Radio configuration changes')); expect(screen.getByText('RAM updated; FRAM save failed')).toBeTruthy();
  fireEvent.pointerDown(document.body); fireEvent.click(saveButton()); await waitFor(() => expect(bridge.save).toHaveBeenCalledTimes(2));
  expect(bridge.save.mock.calls[1][2]).not.toBe(bridge.save.mock.calls[0][2]);
  expect(bridge.save.mock.calls[1][4]).toEqual([{ parameterId: record('rc.roll').parameterId, value: 12 }]);
});
it('requires resolving externally changed values and discarding drafts when the metadata hash changes', async () => {
  await open(); select('Roll channel', '12');
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...record('rc.roll'), value: 8 }]));
  expect(saveButton().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Radio configuration changes')); fireEvent.click(screen.getByText('Keep my edit')); fireEvent.pointerDown(document.body);
  expect(saveButton().disabled).toBe(false);
  act(() => useSessionStore.getState().applyParameterDefinitions([{ ...radioDefinitions(), metadataHash: 'changed' }]));
  expect(saveButton().disabled).toBe(true); expect(screen.getByText(/Definitions changed/)).toBeTruthy();
  fireEvent.click(screen.getByText('Discard local changes'));
  expect(draft().edits).toEqual({}); expect((screen.getByLabelText('Roll channel') as HTMLSelectElement).value).toBe('8');
});
