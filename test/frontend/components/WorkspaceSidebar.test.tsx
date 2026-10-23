import WorkspaceSidebar from '@src/components/WorkspaceSidebar';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import type { SessionConfig } from '@src/models/session';
import { useContextMenuStore } from '@src/store/useContextMenuStore';
import { useRecentDocumentsStore } from '@src/store/useRecentDocumentsStore';
import { useRecoveryStore } from '@src/store/useRecoveryStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { useToastStore } from '@src/store/useToastStore';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const path = 'D:\\飞行日志\\flight 01.hlog';
const recentPath = 'D:\\飞行日志\\recent.ulg';
const session: SessionConfig = {
  id: 'log', name: 'flight 01.hlog',
  transport: { kind: 'file', path, readOnly: true }, parser: { id: 'hlog' },
};

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(undefined);
  useContextMenuStore.setState({ menu: null });
  useToastStore.setState({ messages: [] });
  useRecoveryStore.setState({ entries: [] });
  useRecentDocumentsStore.setState({ documents: [{
    path: recentPath, name: 'recent.ulg', kind: 'ulg', lastOpenedAtMs: 1_000,
  }] });
  useSessionStore.setState({
    sessionsById: { log: session }, sessionOrder: ['log'], activeSessionId: null,
    sessionStatusById: { log: 'ready' }, repeatSendBySession: {},
  });
});

function renderSidebar() {
  render(<><ContextMenuHost /><WorkspaceSidebar
    section="logs" onSelectSection={vi.fn()} onCreate={vi.fn()} onEdit={vi.fn()}
    activeTool="overview" firmwareFlashing={false} cdcFirmwareRunning={false} onSelectTool={vi.fn()}
    sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={vi.fn()}
    onToggleSidebar={vi.fn()} onOpenSettings={vi.fn()}
  /></>);
}

it('reveals the clicked log or recent file without opening or selecting it', async () => {
  renderSidebar();
  for (const [name, expectedPath] of [['flight 01.hlog', path], ['recent.ulg', recentPath]]) {
    fireEvent.contextMenu(screen.getByText(name));
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open file location' }));
    await waitFor(() => expect(invoke).toHaveBeenLastCalledWith('reveal_document_location', { path: expectedPath }));
  }
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('reports a missing file while keeping its log session open', async () => {
  invoke.mockRejectedValueOnce('Document no longer exists');
  renderSidebar();
  fireEvent.contextMenu(screen.getByText('flight 01.hlog'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open file location' }));
  await waitFor(() => expect(useToastStore.getState().messages.at(-1)).toMatchObject({
    tone: 'error', message: 'Document no longer exists',
  }));
  expect(useSessionStore.getState().sessionsById.log).toBe(session);
});

it('places the CDC updater alongside PX4 firmware flashing', () => {
  const onSelectTool = vi.fn();
  render(<WorkspaceSidebar section="tools" onSelectSection={vi.fn()} onCreate={vi.fn()} onEdit={vi.fn()}
    activeTool="firmware" firmwareFlashing={false} cdcFirmwareRunning={false} onSelectTool={onSelectTool}
    sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={vi.fn()} onToggleSidebar={vi.fn()} onOpenSettings={vi.fn()} />);
  expect(screen.getByRole('button', { name: /PX4 Firmware Flash/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /CDC Firmware Update/ }));
  expect(onSelectTool).toHaveBeenCalledWith('cdc-firmware');
});
