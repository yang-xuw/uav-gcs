import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ParameterProfileControls from '@src/components/session/mavlink/hammer/parameters/ParameterProfileControls';
import { useParameterDevice } from '@src/components/session/mavlink/common/parameters/useParameterDevice';
import { createParameterProfile } from '@src/services/mavlink/hammer/parameters/profile';
import { useSessionStore } from '@src/store/useSessionStore';
import { hammerParameter } from '../../../../fixtures/parameters';
import { radioHeartbeat } from '../../../../fixtures/radio';

const bridge = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), read: vi.fn(), write: vi.fn(), batch: vi.fn(), cancel: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: bridge.open, save: bridge.save }));
vi.mock('@src/services/SessionBridge', () => ({
  readParameterProfileFile: bridge.read, writeParameterProfileFile: bridge.write,
  saveParameterBatch: bridge.batch, cancelParameterBatch: bridge.cancel,
}));
const params = [
  hammerParameter({ paramCount: 2, name: 'gain', value: .1 }),
  hammerParameter({ paramCount: 2, parameterId: 90, name: 'limit', value: .1 }),
];
const file = createParameterProfile(params.map(param => ({ ...param, value: .5 })), null);

function Panel() {
  const device = useParameterDevice('params');
  return <ParameterProfileControls key={`${device.generation}:${device.source?.key}:${device.peerConnectedAtMs}`} device={device} />;
}

beforeEach(() => {
  Object.values(bridge).forEach(mock => mock.mockReset());
  bridge.open.mockResolvedValue('/tmp/settings.json');
  bridge.read.mockResolvedValue(JSON.stringify(file));
  bridge.save.mockResolvedValue('/tmp/export.json');
  bridge.write.mockResolvedValue(undefined);
  bridge.batch.mockResolvedValue(undefined);
  bridge.cancel.mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: 'params', name: 'Controller', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  store.setSessionStatusLocally('params', 'connected');
  store.applyDecodedMessages([radioHeartbeat('params')]);
  store.applyMavlinkParams(params);
  store.applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: 2, total: 2, timestampMs: Date.now() }]);
});

async function load() {
  fireEvent.click(screen.getByRole('button', { name: 'Load file…' }));
  await screen.findByRole('checkbox', { name: 'Apply gain' });
}

it('previews current/file values, supports select none/all, and sends only checked parameters on Apply', async () => {
  render(<Panel />);
  await load();
  expect(screen.getByRole('table', { name: 'Parameters to apply' }).textContent).toContain('Device value');
  expect(screen.queryByText(/This file uses different parameter definitions/)).toBeNull();
  expect(bridge.batch).not.toHaveBeenCalled();
  const selectAll = screen.getByRole('checkbox', { name: 'Select all compatible parameters' });
  expect(selectAll).toHaveProperty('checked', true);
  fireEvent.click(selectAll);
  expect(screen.getByRole('button', { name: 'Apply selected (0)' })).toHaveProperty('disabled', true);
  expect(selectAll).toHaveProperty('indeterminate', false);
  fireEvent.click(selectAll);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Apply limit' }));
  expect(selectAll).toHaveProperty('checked', false);
  expect(selectAll).toHaveProperty('indeterminate', true);
  fireEvent.click(screen.getByRole('button', { name: 'Apply selected (1)' }));
  await waitFor(() => expect(bridge.batch).toHaveBeenCalledOnce());
  expect(bridge.batch.mock.calls[0][4]).toEqual([{ parameterId: 42, value: .5 }]);
  expect(screen.getByText('Checking current device values…')).toBeTruthy();
  expect(selectAll).toHaveProperty('disabled', true);
  expect(screen.queryByText(/Saved and verified/)).toBeNull();
});

it('shows incompatible rows unchecked and allows the user to apply other parameters', async () => {
  bridge.read.mockResolvedValue(JSON.stringify({ ...file, parameters: [...file.parameters, { ...file.parameters[0], name: 'missing' }] }));
  render(<Panel />);
  await load();
  expect(screen.getByRole('checkbox', { name: 'Apply missing' })).toHaveProperty('disabled', true);
  expect(screen.getByRole('checkbox', { name: 'Apply missing' })).toHaveProperty('checked', false);
  expect(screen.getByText('not found on this device')).toBeTruthy();
  const selectAll = screen.getByRole('checkbox', { name: 'Select all compatible parameters' });
  expect(selectAll).toHaveProperty('checked', true);
  fireEvent.click(selectAll);
  fireEvent.click(selectAll);
  expect(screen.getByRole('checkbox', { name: 'Apply missing' })).toHaveProperty('checked', false);
  fireEvent.click(screen.getByRole('button', { name: 'Apply selected (2)' }));
  await waitFor(() => expect(bridge.batch).toHaveBeenCalledOnce());
  expect(bridge.batch.mock.calls[0][4]).toHaveLength(2);
});

it('exports actual non-default values regardless of a loaded file or its selection', async () => {
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...params[0], value: .3 }]));
  render(<Panel />);
  await load();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select all compatible parameters' }));
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save differences…' }));
  expect(screen.getByRole('dialog', { name: 'Save parameter differences' })).toBeTruthy();
  expect(screen.getByRole('table', { name: 'Parameters to save' }).textContent).toContain('Default value');
  expect(bridge.save).not.toHaveBeenCalled();
  expect(bridge.write).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Filter file parameters'), { target: { value: 'missing' } });
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...params[0], value: .8 }]));
  fireEvent.click(screen.getByRole('button', { name: 'Save file (1)' }));
  await waitFor(() => expect(bridge.write).toHaveBeenCalledOnce());
  expect(JSON.parse(bridge.write.mock.calls[0][1]).parameters).toEqual([
    { name: 'gain', type: 'float32', elementCount: 1, valueSize: 4, value: .3 },
  ]);
  expect(bridge.batch).not.toHaveBeenCalled();
});

it('previews and saves every parameter including defaults, then loads the full file through the same selection flow', async () => {
  render(<Panel />);
  fireEvent.click(screen.getByRole('button', { name: 'Save all…' }));
  const dialog = screen.getByRole('dialog', { name: 'Save all parameters' });
  expect(dialog.textContent).toContain('gain');
  expect(dialog.textContent).toContain('limit');
  expect(bridge.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save file (2)' }));
  await waitFor(() => expect(bridge.write).toHaveBeenCalledOnce());
  const content = bridge.write.mock.calls[0][1];
  expect(JSON.parse(content)).toMatchObject({ format: 'uav-gcs-parameters', parameters: [{ name: 'gain', value: .1 }, { name: 'limit', value: .1 }] });
  bridge.read.mockResolvedValue(content);
  await load();
  expect(screen.getByRole('button', { name: 'Apply selected (2)' })).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Apply limit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply selected (1)' }));
  await waitFor(() => expect(bridge.batch).toHaveBeenCalledOnce());
  expect(bridge.batch.mock.calls[0][4]).toEqual([{ parameterId: 42, value: .1 }]);
});

it('keeps the reviewed snapshot after cancelling the save picker or a write failure', async () => {
  bridge.save.mockResolvedValueOnce(null);
  bridge.write.mockRejectedValueOnce(new Error('Disk is full'));
  render(<Panel />);
  fireEvent.click(screen.getByRole('button', { name: 'Save all…' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save file (2)' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save file (2)' })).toHaveProperty('disabled', false));
  expect(bridge.write).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save file (2)' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Disk is full');
  expect(screen.getByRole('dialog', { name: 'Save all parameters' })).toBeTruthy();
  expect(bridge.batch).not.toHaveBeenCalled();
});

it('invalidates export previews and pending save pickers when the connection is replaced', async () => {
  let resolve!: (path: string) => void;
  bridge.save.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  render(<Panel />);
  fireEvent.click(screen.getByRole('button', { name: 'Save all…' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save file (2)' }));
  act(() => useSessionStore.setState({ sessionGenerationById: { params: 1 } }));
  await act(async () => resolve('/tmp/export.json'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(bridge.write).not.toHaveBeenCalled();
});

it('keeps batch progress and partial failures visible after leaving and reopening the page', async () => {
  const view = render(<Panel />);
  await load();
  fireEvent.click(screen.getByRole('button', { name: 'Apply selected (2)' }));
  await waitFor(() => expect(bridge.batch).toHaveBeenCalledOnce());
  const batch = useSessionStore.getState().parameterBatchesBySession.params['local:2/1'];
  view.unmount();
  act(() => useSessionStore.getState().applyParameterBatches([{ ...batch, state: 'failed', timestampMs: Date.now(), message: 'FRAM save failed',
    items: [{ ...batch.items[0], state: 'saved' }, { ...batch.items[1], state: 'storage-error' }] }]));
  render(<Panel />);
  expect(screen.getByText('Apply failed · 1 / 2 acknowledged.')).toBeTruthy();
  expect(screen.getByText('FRAM save failed')).toBeTruthy();
  expect(screen.queryByText(/Saved and verified/)).toBeNull();
});

it('ignores a file dialog that completes after the source view closes', async () => {
  let resolve!: (value: string) => void;
  bridge.open.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
  const view = render(<Panel />);
  fireEvent.click(screen.getByRole('button', { name: 'Load file…' }));
  view.unmount();
  await act(async () => { resolve('/tmp/settings.json'); });
  expect(bridge.read).not.toHaveBeenCalled();
  expect(bridge.batch).not.toHaveBeenCalled();
});

it('does not write on dialog cancellation or malformed files', async () => {
  bridge.open.mockResolvedValueOnce(null);
  render(<Panel />);
  fireEvent.click(screen.getByRole('button', { name: 'Load file…' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Load file…' })).toHaveProperty('disabled', false));
  expect(bridge.read).not.toHaveBeenCalled();
  bridge.read.mockResolvedValueOnce('{}');
  fireEvent.click(screen.getByRole('button', { name: 'Load file…' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Unsupported');
  expect(bridge.batch).not.toHaveBeenCalled();
});
