import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BootloaderPanel from '@src/components/BootloaderDialog';

const bridgeMocks = vi.hoisted(() => ({
  startBootloaderDetection: vi.fn(),
  stopBootloaderDetection: vi.fn(),
  flashBootloaderFirmware: vi.fn(),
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

describe('BootloaderPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    bridgeMocks.startBootloaderDetection.mockResolvedValue(undefined);
    bridgeMocks.stopBootloaderDetection.mockResolvedValue(undefined);
    bridgeMocks.flashBootloaderFirmware.mockResolvedValue(undefined);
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

    fireEvent.click(screen.getByRole('button', { name: 'Start Flash' }));

    await waitFor(() =>
      expect(bridgeMocks.flashBootloaderFirmware).toHaveBeenCalledWith(
        null,
        '/tmp/firmware.bin',
      ),
    );
  });

  it('renders detailed backend diagnostics in the flash log', async () => {
    let emitLog: ((entry: { level: string; phase: string; message: string }) => void) | undefined;
    bridgeMocks.onBootloaderLog.mockImplementation(async (callback) => {
      emitLog = callback;
      return vi.fn();
    });

    render(<BootloaderPanel active onFlashingChange={vi.fn()} />);
    await waitFor(() => expect(bridgeMocks.onBootloaderLog).toHaveBeenCalledOnce());

    emitLog?.({
      level: 'warn',
      phase: 'sync',
      message: 'COM7 failed after 4 attempts: operation timed out',
    });

    expect(await screen.findByText(/COM7 failed after 4 attempts/)).toBeTruthy();
  });
});
