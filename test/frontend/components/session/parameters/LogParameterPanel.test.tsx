import LogParameterPanel from '@src/components/session/parameters/LogParameterPanel';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { logParameterSnapshots } from '../../../fixtures/logParameters.generated';

const mocks = vi.hoisted(() => ({ save: vi.fn(), write: vi.fn(), send: vi.fn(), copy: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: mocks.save }));
vi.mock('@src/services/SessionBridge', () => ({ writeParameterProfileFile: mocks.write, sendSessionProtocolCommand: mocks.send }));
vi.mock('@src/services/contextMenu', () => ({ copyText: mocks.copy }));
const sessionId = 'log';
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sessionId, name: 'Flight', parser: { id: 'hlg' }, transport: { kind: 'file', path: '/flight.hlg', readOnly: true } });
  for (const snapshot of logParameterSnapshots) useSessionStore.getState().applyLogParameterSnapshot({ ...snapshot, sessionId, totalCount: snapshot.parameters.length, offset: 0 });
  mocks.save.mockReset().mockResolvedValue('/params.json');
  mocks.write.mockReset().mockResolvedValue(undefined);
  mocks.copy.mockReset().mockResolvedValue(undefined);
  mocks.send.mockReset();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

it('uses the parameter layout with grouping, search and typed read-only details', async () => {
  render(<LogParameterPanel sessionId={sessionId} />);
  expect(screen.getByRole('navigation', { name: 'Parameter groups' })).toBeTruthy();
  expect(screen.getByText('Read only')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Search parameters'), { target: { value: 'debug.counter' } });
  fireEvent.click(screen.getByRole('button', { name: /debug.counter/ }));
  const detail = within(screen.getByLabelText('Parameter details'));
  expect(detail.getByText('uint64[2]')).toBeTruthy();
  expect(detail.getByText('[18446744073709551615, 9007199254740992]')).toBeTruthy();
  expect(detail.queryByText('Default')).toBeNull();
  fireEvent.click(detail.getByRole('button', { name: 'Copy parameter value' }));
  await waitFor(() => expect(mocks.copy).toHaveBeenCalledWith('["18446744073709551615","9007199254740992"]'));
  expect(mocks.send).not.toHaveBeenCalled();
});

it('switches complete snapshots and remembers the selected one when the page reopens', () => {
  const first = render(<LogParameterPanel sessionId={sessionId} />);
  expect(screen.getByLabelText('Parameter snapshot')).toHaveProperty('value', logParameterSnapshots[0].snapshotId);
  fireEvent.change(screen.getByLabelText('Search parameters'), { target: { value: 'ctrl.attitude.gain' } });
  fireEvent.click(screen.getByRole('button', { name: /ctrl.attitude.gain/ }));
  expect(within(screen.getByLabelText('Parameter details')).getByText('[1.25, -0, 3]')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Parameter snapshot'), { target: { value: logParameterSnapshots[1].snapshotId } });
  expect(within(screen.getByLabelText('Parameter details')).getByText('[2.5, -0, 3]')).toBeTruthy();
  first.unmount();
  render(<LogParameterPanel sessionId={sessionId} />);
  expect(screen.getByLabelText('Parameter snapshot')).toHaveProperty('value', logParameterSnapshots[1].snapshotId);
});

it('exports the whole selected snapshot even when the view is filtered', async () => {
  render(<LogParameterPanel sessionId={sessionId} />);
  fireEvent.change(screen.getByLabelText('Parameter snapshot'), { target: { value: logParameterSnapshots[1].snapshotId } });
  fireEvent.change(screen.getByLabelText('Search parameters'), { target: { value: 'debug.signed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Export parameters…' }));
  await waitFor(() => expect(mocks.write).toHaveBeenCalledOnce());
  const profile = JSON.parse(mocks.write.mock.calls[0][1]);
  expect(profile.format).toBe('uav-gcs-parameters');
  expect(profile.parameters).toHaveLength(9);
  expect(profile.parameters.find((entry: { name: string }) => entry.name === 'debug.signed').value).toBe('-9223372036854775808');
  expect(profile.parameters.find((entry: { name: string }) => entry.name === 'ctrl.attitude.gain').value).toEqual([2.5, '-0', 3]);
  expect(mocks.send).not.toHaveBeenCalled();
});

it('does not write an old snapshot when the file reloads while the save dialog is open', async () => {
  let choose!: (path: string) => void;
  mocks.save.mockReturnValueOnce(new Promise<string>(resolve => { choose = resolve; }));
  render(<LogParameterPanel sessionId={sessionId} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export parameters…' }));
  act(() => useSessionStore.setState({ sessionGenerationById: { [sessionId]: 2 } }));
  await act(async () => { choose('/stale.json'); });
  expect(mocks.write).not.toHaveBeenCalled();
});

it('shows an empty state without inventing a parameter set', () => {
  useSessionStore.setState({ logParameterSnapshotsBySession: {} });
  render(<LogParameterPanel sessionId={sessionId} />);
  expect(screen.getByText('This log contains no complete parameter snapshots.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Export parameters…' })).toHaveProperty('disabled', true);
});

it('shows the recorded error when a snapshot value cannot be exported', async () => {
  useSessionStore.setState({ logParameterSnapshotsBySession: { [sessionId]: [{ ...logParameterSnapshots[0], sessionId,
    parameters: logParameterSnapshots[0].parameters.map(parameter => parameter.name === 'ctrl.attitude.gain'
      ? { ...parameter, value: ['NaN', '-0', 3], readError: 'Non-finite FLOAT32 value in log snapshot' } : parameter) }] } });
  render(<LogParameterPanel sessionId={sessionId} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export parameters…' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Non-finite FLOAT32'));
  expect(mocks.save).not.toHaveBeenCalled();
});
