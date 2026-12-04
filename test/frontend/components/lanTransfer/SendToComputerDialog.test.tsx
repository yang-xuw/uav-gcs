import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import SendToComputerDialog, { type LanSendRequest } from '@src/components/lanTransfer/SendToComputerDialog';
import type { LanContact, LanTransferStatus } from '@src/models/lanTransfer';
import { useLanTransferStore } from '@src/store/useLanTransferStore';
import { useToastStore } from '@src/store/useToastStore';

const native = vi.hoisted(() => ({ invoke: vi.fn(), snapshot: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => true }));
vi.mock('@src/services/SessionArchive', () => ({ saveSessionSnapshot: native.snapshot }));

function contact(id: string, name: string, online: boolean): LanContact {
  return {
    id, name, deviceName: name, alias: null, autoReceive: false, chat: true, online, saved: true,
    addresses: ['192.168.1.3:38003'], unread: 0, last: null, revision: 1, receiveDir: null, historyFile: null,
  };
}

const status: LanTransferStatus = {
  name: 'Local GCS', port: 38001, receiving: true, interfaces: [],
  contacts: [contact('alpha', 'Alpha', false), contact('charlie', 'Charlie', true), contact('bravo', 'Bravo', true)],
  transfers: [], browserDownloads: [], share: null, shareRevision: 0, listenerError: null, discoveryError: null,
  recordsDir: '/Documents/uav-gcs/lan', recordsError: null,
};

function show(request: LanSendRequest) {
  const handlers = { onClose: vi.fn(), onOpenConversation: vi.fn(), onOpenLanTransfer: vi.fn() };
  render(<SendToComputerDialog request={request} {...handlers} />);
  return handlers;
}

function computer(name: string) {
  return within(screen.getByRole('list', { name: 'Computers' })).getByRole('button', { name: new RegExp(name) });
}

beforeEach(() => {
  native.invoke.mockReset();
  native.snapshot.mockReset();
  useLanTransferStore.setState({ ...useLanTransferStore.getInitialState(), status });
  useToastStore.setState({ messages: [] });
});

it('sends a document as it is on disk to the chosen computer', async () => {
  const handlers = show({ kind: 'file', name: 'flight.ulg', path: '/logs/flight.ulg' });
  const rows = within(screen.getByRole('list', { name: 'Computers' })).getAllByRole('button');
  expect(rows.map(row => row.textContent)).toEqual([
    expect.stringContaining('Bravo'), expect.stringContaining('Charlie'), expect.stringContaining('Alpha'),
  ]);
  expect(rows[2].textContent).toContain('Offline');

  fireEvent.click(computer('Bravo'));
  await waitFor(() => expect(handlers.onClose).toHaveBeenCalled());
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_files', { contact: 'bravo', paths: ['/logs/flight.ulg'] });
  expect(native.snapshot).not.toHaveBeenCalled();
  const [toast] = useToastStore.getState().messages;
  expect(toast).toMatchObject({ title: 'Sending to Bravo', message: 'flight.ulg' });
  toast.action?.run();
  expect(handlers.onOpenConversation).toHaveBeenCalledWith('bravo');
});

it('saves one snapshot of a live session and reuses it after a failed send', async () => {
  native.snapshot.mockResolvedValue({ path: '/session/UDP_2026-12-05.ugs', bytesWritten: 4096 });
  native.invoke.mockRejectedValueOnce('Bravo is not reachable.').mockResolvedValue(undefined);
  const handlers = show({ kind: 'snapshot', name: 'UDP link', sessionId: 'live-1' });
  expect(screen.getByText(/UGS snapshot/)).toBeTruthy();

  fireEvent.click(computer('Bravo'));
  expect((await screen.findByRole('alert')).textContent).toBe('Bravo is not reachable.');
  expect(handlers.onClose).not.toHaveBeenCalled();

  fireEvent.click(computer('Charlie'));
  await waitFor(() => expect(handlers.onClose).toHaveBeenCalled());
  expect(native.snapshot).toHaveBeenCalledTimes(1);
  expect(native.snapshot).toHaveBeenCalledWith('live-1');
  expect(native.invoke).toHaveBeenLastCalledWith('lan_chat_send_files', { contact: 'charlie', paths: ['/session/UDP_2026-12-05.ugs'] });
});

it('offers LAN Transfer when no other computer is known', () => {
  useLanTransferStore.setState({ status: { ...status, contacts: [] } });
  const handlers = show({ kind: 'file', name: 'flight.ulg', path: '/logs/flight.ulg' });
  fireEvent.click(screen.getByRole('button', { name: 'Add a computer by address…' }));
  expect(handlers.onOpenLanTransfer).toHaveBeenCalled();
});
