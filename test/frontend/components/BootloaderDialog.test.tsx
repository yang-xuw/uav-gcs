import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BootloaderPanel from '@src/components/BootloaderDialog';
import type { FlashStatus } from '@src/services/TauriBridge';
import { appendAppLog } from '@src/store/useAppLogStore';

const bridgeMocks = vi.hoisted(() => ({
  startBootloaderDetection: vi.fn(),
  stopBootloaderDetection: vi.fn(),
  flashBootloaderFirmware: vi.fn(),
  getBootloaderFlashStatus: vi.fn(),
  cancelBootloaderFlash: vi.fn(),
  onFlashProgress: vi.fn(),
  onBootloaderFound: vi.fn(),
  onBootloaderLog: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock('@src/services/TauriBridge', () => bridgeMocks);
vi.mock('@tauri-apps/plugin-dialog', () => dialogMocks);
vi.mock('@src/store/useAppLogStore', () => ({ appendAppLog: vi.fn() }));
vi.mock('@src/store/useToastStore', () => ({ showToast: vi.fn() }));

function flashStatus(patch: Partial<FlashStatus> = {}): FlashStatus {
  return { taskId: 'px4-1', revision: 1, running: true, stage: 'programming', percent: 30, message: 'Writing firmware', logs: [], ...patch };
}

describe('BootloaderPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    bridgeMocks.startBootloaderDetection.mockResolvedValue(undefined);
    bridgeMocks.stopBootloaderDetection.mockResolvedValue(undefined);
    bridgeMocks.flashBootloaderFirmware.mockResolvedValue(undefined);
    bridgeMocks.getBootloaderFlashStatus.mockResolvedValue(null);
    bridgeMocks.cancelBootloaderFlash.mockResolvedValue(undefined);
    bridgeMocks.onBootloaderFound.mockResolvedValue(vi.fn());
    bridgeMocks.onFlashProgress.mockResolvedValue(vi.fn());
    bridgeMocks.onBootloaderLog.mockResolvedValue(vi.fn());
    dialogMocks.open.mockResolvedValue('/tmp/firmware.bin');
  });

  it('registers the found listener before starting detection', async () => {
    render(<BootloaderPanel active onFlashingChange={vi.fn()} />);

    await waitFor(() => expect(bridgeMocks.startBootloaderDetection).toHaveBeenCalledOnce());
    expect(bridgeMocks.onBootloaderFound.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeMocks.startBootloaderDetection.mock.invocationCallOrder[0],
    );
    expect(bridgeMocks.onBootloaderLog.mock.invocationCallOrder[0]).toBeLessThan(
      bridgeMocks.startBootloaderDetection.mock.invocationCallOrder[0],
    );
  });

  it('stops background detection when the firmware workspace is hidden', async () => {
    const { rerender } = render(<BootloaderPanel active onFlashingChange={vi.fn()} />);
    await waitFor(() => expect(bridgeMocks.startBootloaderDetection).toHaveBeenCalledOnce());

    rerender(<BootloaderPanel active={false} onFlashingChange={vi.fn()} />);

    await waitFor(() => expect(bridgeMocks.stopBootloaderDetection).toHaveBeenCalled());
  });

  it('can wait and flash when no bootloader was detected before starting', async () => {
    render(<BootloaderPanel active onFlashingChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }));
    await waitFor(() => expect(dialogMocks.open).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByDisplayValue('/tmp/firmware.bin')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Start update' }));

    await waitFor(() =>
      expect(bridgeMocks.flashBootloaderFirmware).toHaveBeenCalledWith(
        null,
        '/tmp/firmware.bin',
      ),
    );
  });

  it('tracks and cancels a flash started before the panel opened', async () => {
    bridgeMocks.getBootloaderFlashStatus.mockResolvedValue(flashStatus({ taskId: 'mcp-task' }));
    const onFlashingChange = vi.fn();
    render(<BootloaderPanel active onFlashingChange={onFlashingChange} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onFlashingChange).toHaveBeenCalledWith(true);
    expect(bridgeMocks.startBootloaderDetection).not.toHaveBeenCalled();
    expect(bridgeMocks.cancelBootloaderFlash).toHaveBeenCalledWith('mcp-task');
  });

  it('shows scan problems in the panel and sends probe details only to diagnostics', async () => {
    let emitLog: ((entry: { level: string; phase: string; message: string }) => void) | undefined;
    bridgeMocks.onBootloaderLog.mockImplementation(async (callback) => {
      emitLog = callback;
      return vi.fn();
    });

    render(<BootloaderPanel active onFlashingChange={vi.fn()} />);
    await waitFor(() => expect(bridgeMocks.onBootloaderLog).toHaveBeenCalledOnce());

    act(() => {
      emitLog?.({ level: 'debug', phase: 'sync', message: 'COM3 did not answer as a PX4 bootloader' });
      emitLog?.({ level: 'warn', phase: 'device-info', message: 'COM7 synchronized but device info failed' });
    });

    expect(await screen.findByText('COM7 synchronized but device info failed')).toBeTruthy();
    expect(screen.queryByText(/COM3 did not answer/)).toBeNull();
    expect(appendAppLog).toHaveBeenCalledWith(expect.objectContaining({ level: 'debug', message: 'COM3 did not answer as a PX4 bootloader' }));
  });

  it('renders the native task log and pauses scanning after the task ends', async () => {
    let emitStatus: ((status: FlashStatus) => void) | undefined;
    bridgeMocks.onFlashProgress.mockImplementation(async (callback) => {
      emitStatus = callback;
      return vi.fn();
    });
    render(<BootloaderPanel active onFlashingChange={vi.fn()} />);
    await waitFor(() => expect(bridgeMocks.startBootloaderDetection).toHaveBeenCalledOnce());

    act(() => emitStatus?.(flashStatus({ revision: 2, logs: [{ timestampMs: 0, level: 'info', message: 'Erase finished in 3.1s' }] })));
    expect(screen.getByText('Writing firmware', { selector: 'span' })).toBeTruthy();
    expect(screen.getByText('Erase finished in 3.1s')).toBeTruthy();

    act(() => emitStatus?.(flashStatus({ revision: 3, running: false, stage: 'done', percent: 100, message: 'Flash complete' })));
    expect(screen.getByText('Complete')).toBeTruthy();
    await waitFor(() => expect(bridgeMocks.stopBootloaderDetection).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Scan again' }));
    await waitFor(() => expect(bridgeMocks.startBootloaderDetection).toHaveBeenCalledTimes(2));
  });
});
