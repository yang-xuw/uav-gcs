import CdcFirmwarePanel from '@src/components/CdcFirmwarePanel';
import type { CdcFirmwareSnapshot } from '@src/models/cdcFirmware';
import { useToastStore } from '@src/store/useToastStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { cdcDevice, cdcPackage, cdcSnapshot } from '../fixtures/cdcFirmware';

const native = vi.hoisted(() => ({ open: vi.fn(), inspect: vi.fn(), status: vi.fn(), listen: vi.fn(), start: vi.fn(), cancel: vi.fn(), ports: vi.fn(), unsubscribe: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: native.open }));
vi.mock('@src/services/SessionBridge', () => ({ listSerialPorts: native.ports }));
vi.mock('@src/services/CdcFirmwareBridge', () => ({ inspectCdcFirmwarePackage: native.inspect, getCdcFirmwareStatus: native.status,
  onCdcFirmwareStatus: native.listen, startCdcFirmwareTask: native.start, cancelCdcFirmwareTask: native.cancel }));
let notify: (snapshot: CdcFirmwareSnapshot) => void;
const filePath = '/firmware/flying_hammer_app.pkg';

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ messages: [] });
  native.open.mockResolvedValue(filePath);
  native.inspect.mockResolvedValue(cdcPackage);
  native.status.mockResolvedValue(cdcSnapshot());
  native.ports.mockResolvedValue([{ name: 'COM9', port_type: 'Flying Hammer Bootloader' }]);
  native.listen.mockImplementation((callback: typeof notify) => { notify = callback; return Promise.resolve(native.unsubscribe); });
  native.start.mockResolvedValue(cdcSnapshot({ revision: 2, running: true, action: 'update', stage: 'waiting', message: 'Waiting for device' }));
  native.cancel.mockResolvedValue(undefined);
});

async function setup(blocked = false) {
  const onRunningChange = vi.fn();
  const view = render(<CdcFirmwarePanel active blocked={blocked} onRunningChange={onRunningChange} />);
  await waitFor(() => expect(native.status).toHaveBeenCalledOnce());
  await screen.findByRole('option', { name: /COM9/ });
  return { ...view, onRunningChange };
}
async function selectPackage() {
  fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
  await screen.findByText('CRC32 / SHA-256 verified');
}

it('requires a validated package and passes the selected serial port to the native updater', async () => {
  const { onRunningChange } = await setup();
  expect(screen.getByRole('button', { name: 'Start update' }).hasAttribute('disabled')).toBe(true);
  await selectPackage();
  expect(screen.getByText(cdcPackage.firmwareVersion)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Bootloader port'), { target: { value: 'COM9' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start update' }));
  await waitFor(() => expect(native.start).toHaveBeenCalledWith('update', 'COM9', filePath));
  await screen.findByRole('button', { name: 'Cancel task' });
  expect(onRunningChange).toHaveBeenLastCalledWith(true);
});

it('keeps invalid packages disabled and shows the native validation error', async () => {
  native.inspect.mockRejectedValueOnce('Package body SHA-256 does not match');
  await setup();
  fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
  expect((await screen.findByRole('alert')).textContent).toContain('SHA-256 does not match');
  expect(screen.getByRole('button', { name: 'Start update' }).hasAttribute('disabled')).toBe(true);
  expect(native.start).not.toHaveBeenCalled();
});

it('keeps 100% in verification until END and retains committed results when reboot confirmation is lost', async () => {
  const { rerender, onRunningChange } = await setup();
  await selectPackage();
  fireEvent.click(screen.getByRole('button', { name: 'Start update' }));
  await screen.findByRole('button', { name: 'Cancel task' });
  act(() => notify(cdcSnapshot({ revision: 10, running: true, action: 'update', stage: 'verifying', percent: 100, message: 'Waiting for END' })));
  expect(screen.getByText('Verifying and committing')).toBeTruthy();
  expect(screen.queryByText('Complete')).toBeNull();
  rerender(<CdcFirmwarePanel active={false} blocked={false} onRunningChange={onRunningChange} />);
  expect(native.unsubscribe).not.toHaveBeenCalled();
  act(() => notify(cdcSnapshot({ revision: 12, action: 'update', stage: 'committed', percent: 100, committed: true,
    portName: 'COM9', device: { ...cdcDevice, state: 6, transferId: 81 }, message: 'Firmware committed; reboot unconfirmed' })));
  expect(screen.getByText('Committed · reboot unconfirmed')).toBeTruthy();
  expect(onRunningChange).toHaveBeenLastCalledWith(false);
  expect(useToastStore.getState().messages.at(-1)?.tone).toBe('warning');
  act(() => notify(cdcSnapshot({ revision: 11, running: true, stage: 'transferring' })));
  expect(screen.getByText('Committed · reboot unconfirmed')).toBeTruthy();
});

it('waits for backend cancellation instead of treating the cancel command as completion', async () => {
  const { onRunningChange } = await setup();
  act(() => notify(cdcSnapshot({ revision: 2, running: true, action: 'update', stage: 'transferring', percent: 20 })));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
  await waitFor(() => expect(native.cancel).toHaveBeenCalledOnce());
  expect(onRunningChange).toHaveBeenLastCalledWith(true);
  act(() => notify(cdcSnapshot({ revision: 3, running: true, cancelRequested: true, stage: 'cancelling' })));
  expect(screen.getByRole('button', { name: 'Cancelling…' }).hasAttribute('disabled')).toBe(true);
  act(() => notify(cdcSnapshot({ revision: 4, running: false, stage: 'cancelled', message: 'ABORT acknowledged' })));
  expect(onRunningChange).toHaveBeenLastCalledWith(false);
});

it('preserves newer task events when the initial status query arrives late and releases a late listener', async () => {
  let resolveStatus: (snapshot: CdcFirmwareSnapshot) => void = () => {};
  native.status.mockImplementationOnce(() => new Promise(resolve => { resolveStatus = resolve; }));
  const { unmount } = await setup();
  act(() => notify(cdcSnapshot({ revision: 5, running: true, stage: 'transferring' })));
  await act(async () => resolveStatus(cdcSnapshot()));
  expect(screen.getByRole('button', { name: 'Cancel task' })).toBeTruthy();
  unmount();
  expect(native.unsubscribe).toHaveBeenCalledOnce();
  let resolveListener: (unlisten: () => void) => void = () => {};
  native.listen.mockImplementationOnce(() => new Promise(resolve => { resolveListener = resolve; }));
  const second = render(<CdcFirmwarePanel active blocked={false} onRunningChange={vi.fn()} />);
  second.unmount();
  await act(async () => resolveListener(native.unsubscribe));
  expect(native.unsubscribe).toHaveBeenCalledTimes(2);
});

it('blocks device operations while the PX4 tool is flashing', async () => {
  await setup(true); await selectPackage();
  expect(screen.getByRole('button', { name: 'Start update' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: 'Read device' }).hasAttribute('disabled')).toBe(true);
});
