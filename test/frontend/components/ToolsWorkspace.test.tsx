import ToolsWorkspace from '@src/components/ToolsWorkspace';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

const { firmwareLoaded, cdcLoaded } = vi.hoisted(() => ({ firmwareLoaded: vi.fn(), cdcLoaded: vi.fn() }));
vi.mock('@src/components/BootloaderDialog', () => {
  firmwareLoaded();
  return { default: function Firmware({ active }: { active: boolean }) {
    const [running, setRunning] = useState(false);
    return <button onClick={() => setRunning(true)}>{running ? 'Flash running' : 'Start flash'} · {active ? 'Active' : 'Hidden'}</button>;
  } };
});
vi.mock('@src/components/CdcFirmwarePanel', () => {
  cdcLoaded();
  return { default: function CdcFirmware({ active }: { active: boolean }) {
    const [running, setRunning] = useState(false);
    return <button onClick={() => setRunning(true)}>{running ? 'CDC running' : 'Start CDC'} · {active ? 'Active' : 'Hidden'}</button>;
  } };
});

it('loads firmware on first use and preserves its task state when leaving the tool', async () => {
  const props = { onFirmwareFlashingChange: vi.fn(), firmwareFlashing: false, cdcFirmwareOpened: false,
    cdcFirmwareActive: false, cdcFirmwareRunning: false, onCdcFirmwareRunningChange: vi.fn() };
  const { rerender } = render(<ToolsWorkspace {...props} activeTool="overview" firmwareOpened={false} firmwareActive={false} />);
  expect(firmwareLoaded).not.toHaveBeenCalled();
  rerender(<ToolsWorkspace {...props} activeTool="firmware" firmwareOpened firmwareActive />);
  fireEvent.click(await screen.findByRole('button', { name: 'Start flash · Active' }));
  rerender(<ToolsWorkspace {...props} activeTool="overview" firmwareOpened firmwareActive={false} />);
  expect(screen.getByRole('button', { name: 'Flash running · Hidden', hidden: true })).toBeTruthy();
  rerender(<ToolsWorkspace {...props} activeTool="firmware" firmwareOpened firmwareActive />);
  expect(screen.getByRole('button', { name: 'Flash running · Active' })).toBeTruthy();
  expect(firmwareLoaded).toHaveBeenCalledOnce();
});

it('loads CDC separately and keeps its task mounted across tools and workspaces', async () => {
  const props = { onFirmwareFlashingChange: vi.fn(), firmwareFlashing: false, firmwareOpened: false,
    firmwareActive: false, cdcFirmwareOpened: false, cdcFirmwareActive: false, cdcFirmwareRunning: false, onCdcFirmwareRunningChange: vi.fn() };
  const { rerender } = render(<ToolsWorkspace {...props} activeTool="overview" />);
  expect(cdcLoaded).not.toHaveBeenCalled();
  rerender(<ToolsWorkspace {...props} activeTool="cdc-firmware" cdcFirmwareOpened cdcFirmwareActive />);
  fireEvent.click(await screen.findByRole('button', { name: 'Start CDC · Active' }));
  rerender(<ToolsWorkspace {...props} activeTool="firmware" cdcFirmwareOpened cdcFirmwareActive={false} />);
  expect(screen.getByRole('button', { name: 'CDC running · Hidden', hidden: true })).toBeTruthy();
  rerender(<ToolsWorkspace {...props} activeTool="cdc-firmware" cdcFirmwareOpened cdcFirmwareActive />);
  expect(screen.getByRole('button', { name: 'CDC running · Active' })).toBeTruthy();
  expect(cdcLoaded).toHaveBeenCalledOnce();
});
