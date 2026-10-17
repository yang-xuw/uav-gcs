import ToolsWorkspace from '@src/components/ToolsWorkspace';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';

const { firmwareLoaded } = vi.hoisted(() => ({ firmwareLoaded: vi.fn() }));
vi.mock('@src/components/BootloaderDialog', () => {
  firmwareLoaded();
  return { default: function Firmware({ active }: { active: boolean }) {
    const [running, setRunning] = useState(false);
    return <button onClick={() => setRunning(true)}>{running ? 'Flash running' : 'Start flash'} · {active ? 'Active' : 'Hidden'}</button>;
  } };
});

it('loads firmware on first use and preserves its task state when leaving the tool', async () => {
  const props = { onFirmwareFlashingChange: vi.fn() };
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
