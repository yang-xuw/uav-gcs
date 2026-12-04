import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LanTransferPanel from '@src/components/lanTransfer/LanTransferPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import ToastHost from '@src/components/ui/ToastHost';
import type { LanChatEntry, LanContact, LanTransfer, LanTransferStatus } from '@src/models/lanTransfer';
import type { ParserDescriptor } from '@src/models/session';
import { openLanConversation, watchLanTransfers } from '@src/services/lanTransfer';
import { useLanTransferStore } from '@src/store/useLanTransferStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { useToastStore } from '@src/store/useToastStore';

const native = vi.hoisted(() => ({
  invoke: vi.fn(), open: vi.fn(), changed: undefined as (() => void) | undefined,
  openDocument: vi.fn(),
}));

vi.mock('@src/services/openDocument', () => ({ openDocumentPath: native.openDocument }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: native.open }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => undefined }),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (_event: string, changed: () => void) => {
    native.changed = changed;
    return () => { native.changed = undefined; };
  },
}));

const now = Date.now();

function contact(overrides: Partial<LanContact> & Pick<LanContact, 'id' | 'name'>): LanContact {
  return {
    deviceName: overrides.name, alias: null, autoReceive: false, chat: true, online: true, saved: true,
    addresses: ['192.168.1.3:38003'], unread: 0, last: null, revision: 1,
    receiveDir: `/Documents/uav-gcs/lan/received/${overrides.name}`,
    historyFile: `/Documents/uav-gcs/lan/history/${overrides.id}.jsonl`,
    ...overrides,
  };
}

const bravo = contact({
  id: 'bravo', name: 'Bravo', unread: 2,
  last: { kind: 'message', direction: 'incoming', text: 'Battery swapped', atMs: now - 60_000 },
});
const legacy = contact({
  id: 'ip-192-168-1-7', name: 'Old GCS', chat: false, online: false,
  last: { kind: 'transfer', direction: 'outgoing', text: 'flight.ulg', atMs: now - 86_400_000 * 3 },
});
const nearby = contact({ id: 'charlie', name: 'Charlie', saved: false, last: null, revision: 0 });

const status: LanTransferStatus = {
  name: 'Local GCS', port: 38001, receiving: true,
  interfaces: [{ name: 'Wi-Fi', ip: '192.168.1.2' }],
  contacts: [nearby, legacy, bravo],
  transfers: [], browserDownloads: [], share: null, shareRevision: 0, listenerError: null, discoveryError: null,
  recordsDir: '/Documents/uav-gcs/lan', recordsError: null,
};

const pendingId = 'a'.repeat(32);
const history: LanChatEntry[] = [
  { kind: 'message', id: 'm1', direction: 'outgoing', text: 'Ready for the hover test?', atMs: now - 120_000, delivery: 'delivered', error: null },
  { kind: 'message', id: 'm2', direction: 'outgoing', text: 'Lost text', atMs: now - 110_000, delivery: 'failed', error: 'Connection refused' },
  { kind: 'message', id: 'm3', direction: 'incoming', text: 'Battery swapped\nGo ahead', atMs: now - 60_000, delivery: 'received', error: null },
  {
    kind: 'transfer', id: pendingId, direction: 'incoming', atMs: now - 30_000, roots: ['Flight 12'], rootCount: 1,
    fileCount: 3, totalBytes: 4096, phase: null, bytes: 0, filesDone: 0, destination: null, saved: [], error: null,
  },
  {
    kind: 'transfer', id: 'b'.repeat(32), direction: 'outgoing', atMs: now - 20_000, roots: ['params.json', 'mission.plan'], rootCount: 2,
    fileCount: 2, totalBytes: 2048, phase: null, bytes: 0, filesDone: 0, destination: null, saved: [], error: null,
  },
];

function pending(): LanTransfer {
  return {
    id: pendingId, direction: 'incoming', peer: 'Bravo', address: '192.168.1.3', startedAtMs: now - 30_000,
    phase: 'pending', fileCount: 3, filesDone: 0, totalBytes: 4096, bytes: 0, progress: 'unreported',
    roots: ['Flight 12'], rootCount: 1, currentFile: null, destination: null, saved: [], error: null, retry: false,
  };
}

function describePaths(paths: string[]) {
  return paths.map(path => {
    const name = path.split('/').at(-1);
    const directory = !name?.includes('.');
    return { path, name, directory, bytes: directory ? null : 2048, createdAtMs: null, modifiedAtMs: null };
  });
}

function respond(snapshot: () => LanTransferStatus = () => status, entries: LanChatEntry[] = history) {
  native.invoke.mockImplementation(async (command: string, args?: { paths: string[]; }) => {
    if (command === 'lan_transfer_status') return snapshot();
    if (command === 'lan_chat_history') return entries;
    if (command === 'lan_chat_add_address') return 'delta';
    if (command === 'lan_transfer_describe_paths') return describePaths(args?.paths ?? []);
    return undefined;
  });
}

function attach(kind: 'files' | 'folders') {
  fireEvent.click(screen.getByRole('button', { name: `Attach ${kind}` }));
}

beforeEach(() => {
  native.open.mockReset();
  native.invoke.mockReset();
  respond();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  useLanTransferStore.setState({ ...useLanTransferStore.getInitialState(), status });
  useToastStore.setState({ messages: [] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function calls(command: string) {
  return native.invoke.mock.calls.filter(([name]) => name === command);
}

it('lists recent conversations first and nearby computers after them', () => {
  render(<LanTransferPanel />);
  const rows = within(screen.getByRole('list', { name: 'Computers' })).getAllByRole('button');
  expect(rows.map(row => row.textContent)).toEqual([
    expect.stringContaining('Bravo'), expect.stringContaining('Old GCS'), expect.stringContaining('Charlie'),
  ]);
  expect(within(rows[0]).getByLabelText('2 unread').textContent).toBe('2');
  expect(rows[0].textContent).toContain('Battery swapped');
  expect(rows[1].textContent).toContain('You: flight.ulg');
  expect(rows[2].textContent).toContain('On this network');

  fireEvent.change(screen.getByRole('textbox', { name: 'Search conversations' }), { target: { value: 'old' } });
  expect(within(screen.getByRole('list', { name: 'Computers' })).getAllByRole('button')).toHaveLength(1);
});

it('opens a conversation, marks it read and shows messages and transfers in order', async () => {
  render(<LanTransferPanel />);
  fireEvent.click(screen.getByRole('button', { name: /Bravo/ }));

  const conversation = await screen.findByRole('list', { name: 'Conversation with Bravo' });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_history', { contact: 'bravo' });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_mark_read', { contact: 'bravo' });
  expect(within(conversation).getByRole('separator').textContent).toBe('Today');
  expect(within(conversation).getByText(/Battery swapped/).textContent).toBe('Battery swapped\nGo ahead');
  expect(within(conversation).getByLabelText('Delivered')).toBeTruthy();
  expect(within(conversation).getByText('Connection refused')).toBeTruthy();

  // Without a live job, a transfer with no recorded end was interrupted by an earlier exit.
  const sent = within(conversation).getByRole('article', { name: 'Files to Bravo: params.json +1 more' });
  expect(within(sent).getByText('Interrupted')).toBeTruthy();

  fireEvent.click(within(conversation).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_retry_message', { contact: 'bravo', id: 'm2' }));
});

it('sends with Enter and keeps Shift+Enter and IME composition in the draft', async () => {
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  render(<LanTransferPanel />);
  const input = await screen.findByRole('textbox', { name: 'Message Bravo' });

  fireEvent.change(input, { target: { value: 'Line one' } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(calls('lan_chat_send_message')).toHaveLength(0);

  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_message', { contact: 'bravo', text: 'Line one' }));
  expect((input as HTMLTextAreaElement).value).toBe('');
  expect(calls('lan_chat_send_files')).toHaveLength(0);
});

it('stages chosen files and folders in the composer and sends them with the message', async () => {
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  native.open.mockResolvedValueOnce(['/data/flight.ulg', '/data/notes.txt']).mockResolvedValueOnce(['/data/logs']);
  render(<><ContextMenuHost /><LanTransferPanel /></>);
  const input = await screen.findByRole('textbox', { name: 'Message Bravo' });
  expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true);

  attach('files');
  const staged = within(await screen.findByRole('list', { name: 'Attachments' }));
  await staged.findByText('notes.txt');
  attach('folders');
  await staged.findByText('logs');
  expect(native.open).toHaveBeenLastCalledWith(expect.objectContaining({ directory: true }));
  expect(calls('lan_chat_send_files')).toHaveLength(0);

  fireEvent.click(staged.getByRole('button', { name: 'Remove notes.txt' }));
  fireEvent.change(input, { target: { value: 'Logs from today' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_files', { contact: 'bravo', paths: ['/data/flight.ulg', '/data/logs'] }));
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_message', { contact: 'bravo', text: 'Logs from today' });
  expect(screen.queryByRole('list', { name: 'Attachments' })).toBeNull();
  expect(useLanTransferStore.getState().attachments.bravo).toEqual([]);
});

it('restores the draft when a message cannot be queued', async () => {
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  native.invoke.mockImplementation(async (command: string) => {
    if (command === 'lan_chat_history') return [];
    if (command === 'lan_chat_send_message') throw 'This computer is no longer on the network.';
    return undefined;
  });
  render(<><ToastHost /><LanTransferPanel /></>);
  const input = await screen.findByRole('textbox', { name: 'Message Bravo' });
  fireEvent.change(input, { target: { value: 'Still here?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('This computer is no longer on the network.');
  expect((input as HTMLTextAreaElement).value).toBe('Still here?');
});

it('accepts a pending transfer into the contact folder, another folder, or declines it', async () => {
  useLanTransferStore.setState({ activeContactId: 'bravo', status: { ...status, transfers: [pending()] } });
  native.open.mockResolvedValueOnce('/mnt/usb');
  render(<LanTransferPanel />);
  const request = await screen.findByRole('article', { name: 'Files from Bravo: Flight 12' });
  expect(within(request).getByText('Waiting for you')).toBeTruthy();
  expect(within(request).getByText('3 files · 4.0 KiB')).toBeTruthy();

  fireEvent.click(within(request).getByRole('button', { name: 'Accept' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_accept_transfer', { contact: 'bravo', id: pendingId, destination: null }));
  fireEvent.click(within(request).getByRole('button', { name: 'Save to…' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_accept_transfer', { contact: 'bravo', id: pendingId, destination: '/mnt/usb' }));
  fireEvent.click(within(request).getByRole('button', { name: 'Decline' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_transfer_cancel', { id: pendingId, direction: 'incoming' }));
});

it('shows live progress and opens the received folder once complete', async () => {
  const running: LanTransfer = { ...pending(), phase: 'running', progress: 'transferring', bytes: 1024, filesDone: 1, currentFile: 'Flight 12/log.ulg' };
  useLanTransferStore.setState({ activeContactId: 'bravo', status: { ...status, transfers: [running] } });
  render(<LanTransferPanel />);
  const request = await screen.findByRole('article', { name: 'Files from Bravo: Flight 12' });
  expect(within(request).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('25');
  expect(within(request).getByText('Flight 12/log.ulg')).toBeTruthy();
  expect(within(request).getByText('1 of 3 files')).toBeTruthy();

  act(() => useLanTransferStore.setState({
    status: { ...status, transfers: [{ ...running, phase: 'complete', bytes: 4096, filesDone: 3, destination: '/lan/received/Bravo/LAN transfer 1' }] },
  }));
  fireEvent.click(within(request).getByRole('button', { name: 'Open folder' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_open_transfer', { contact: 'bravo', id: pendingId }));
  // A folder is not a document UAV GCS can open.
  expect(within(request).queryByRole('button', { name: /Open in UAV GCS/ })).toBeNull();
});

const ulgParser: ParserDescriptor = {
  id: 'ulg', displayName: 'ULog', sourceKind: 'file', fileExtensions: ['ulg'],
  capabilities: { decodedView: true, numericChannels: true, protocolPanel: null, txTemplates: false, messageHistory: true },
};

function receivedDocuments(roots: string[], saved: string[]): LanChatEntry {
  return {
    kind: 'transfer', id: 'c'.repeat(32), direction: 'incoming', atMs: now - 10_000, roots, rootCount: roots.length,
    fileCount: roots.length, totalBytes: 4096, phase: 'complete', bytes: 4096, filesDone: roots.length,
    destination: '/lan/received/Bravo', saved, error: null,
  };
}

it('opens a received log at its saved name and shows it', async () => {
  useSessionStore.setState({ parserDescriptors: [ulgParser] });
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  respond(() => status, [receivedDocuments(['flight.ulg'], ['/lan/received/Bravo/flight (2).ulg'])]);
  native.openDocument.mockResolvedValueOnce({ sessionId: 'opened', name: 'flight (2).ulg', kind: 'ulg' });
  const shown = vi.fn();
  render(<LanTransferPanel onOpenSession={shown} />);

  const received = await screen.findByRole('article', { name: 'Files from Bravo: flight.ulg' });
  fireEvent.click(within(received).getByRole('button', { name: 'Open in UAV GCS' }));
  await waitFor(() => expect(shown).toHaveBeenCalledWith('opened'));
  expect(native.openDocument).toHaveBeenCalledWith('/lan/received/Bravo/flight (2).ulg');
});

it('lets the user choose among several received documents', async () => {
  useSessionStore.setState({ parserDescriptors: [ulgParser] });
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  respond(() => status, [receivedDocuments(
    ['a.ulg', 'notes.txt', 'b.ugs'],
    ['/lan/received/Bravo/a.ulg', '/lan/received/Bravo/notes.txt', '/lan/received/Bravo/b.ugs'],
  )]);
  native.openDocument.mockResolvedValueOnce({ sessionId: 'archive', name: 'b', kind: 'ugs' });
  const shown = vi.fn();
  render(<><ContextMenuHost /><LanTransferPanel onOpenSession={shown} /></>);

  const received = await screen.findByRole('article', { name: /Files from Bravo/ });
  fireEvent.click(within(received).getByRole('button', { name: 'Open in UAV GCS…' }));
  const items = await screen.findAllByRole('menuitem');
  expect(items.map(item => item.textContent)).toEqual(['a.ulg', 'b.ugs']);
  fireEvent.click(items[1]);
  await waitFor(() => expect(shown).toHaveBeenCalledWith('archive'));
  expect(native.openDocument).toHaveBeenCalledWith('/lan/received/Bravo/b.ugs');
});

it('limits older versions to files and toggles automatic reception per contact', async () => {
  useLanTransferStore.setState({ activeContactId: legacy.id });
  respond(() => status, []);
  native.open.mockResolvedValueOnce(['/data/flight.ulg']);
  render(<><ContextMenuHost /><LanTransferPanel /></>);
  const input = await screen.findByRole('textbox', { name: 'Message Old GCS' });
  expect((input as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.getByText(/runs an older UAV GCS/)).toBeTruthy();

  attach('files');
  await screen.findByRole('list', { name: 'Attachments' });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_files', { contact: legacy.id, paths: ['/data/flight.ulg'] }));
  expect(calls('lan_chat_send_message')).toHaveLength(0);

  fireEvent.click(screen.getByRole('switch', { name: 'Automatically receive files' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_set_auto_receive', { contact: legacy.id, enabled: true }));
});

it('adds a computer by address and opens its conversation', async () => {
  render(<LanTransferPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Add computer by address' }));
  const address = screen.getByRole('textbox', { name: 'Computer address' });
  fireEvent.change(address, { target: { value: '192.168.1.300:4' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(screen.getByRole('alert').textContent).toContain('IPv4 address and port');
  expect(calls('lan_chat_add_address')).toHaveLength(0);

  fireEvent.change(address, { target: { value: '192.168.1.40:41200' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(useLanTransferStore.getState().activeContactId).toBe('delta'));
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_add_address', { address: '192.168.1.40:41200' });
});

it('announces new activity outside the open conversation once and opens it from the toast', async () => {
  let snapshot: LanTransferStatus = { ...status, contacts: [{ ...bravo, unread: 0 }] };
  respond(() => snapshot);
  const openConversation = vi.fn(openLanConversation);
  const stop = watchLanTransfers(openConversation);
  try {
    render(<ToastHost />);
    await waitFor(() => expect(useLanTransferStore.getState().status).toBe(snapshot));
    await act(async () => {
      snapshot = {
        ...status,
        contacts: [{ ...bravo, unread: 1, revision: 2, last: { kind: 'transfer', direction: 'incoming', text: 'Flight 12', atMs: now } }],
      };
      native.changed?.();
    });
    await screen.findByText('Sent Flight 12');
    await act(async () => { native.changed?.(); });
    expect(calls('lan_transfer_play_notification')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Open conversation' }));
    expect(openConversation).toHaveBeenCalledWith('bravo');
    expect(useLanTransferStore.getState().activeContactId).toBe('bravo');

    // The open, focused conversation shows new messages without announcing them.
    useLanTransferStore.setState({ panelVisible: true });
    await act(async () => {
      snapshot = { ...snapshot, contacts: [{ ...snapshot.contacts[0], unread: 2, revision: 3 }] };
      native.changed?.();
    });
    expect(calls('lan_transfer_play_notification')).toHaveLength(1);
  } finally {
    stop?.();
  }
});

it('keeps the browser download link in its own dialog', async () => {
  native.open.mockResolvedValueOnce(['/data/report.pdf']);
  render(<><ContextMenuHost /><LanTransferPanel /></>);
  fireEvent.click(screen.getByRole('button', { name: /Browser link/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Browser download link' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Add…' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Files…' }));
  await dialog.findByText('report.pdf');
  expect(native.invoke).toHaveBeenCalledWith('lan_transfer_share', { address: '192.168.1.2', paths: ['/data/report.pdf'], revision: 1 });
});

it('leaves messages unread while another workspace hides the panel', async () => {
  useLanTransferStore.setState({ activeContactId: 'bravo' });
  const { rerender } = render(<LanTransferPanel active={false} />);
  await screen.findByRole('list', { name: 'Conversation with Bravo' });
  expect(useLanTransferStore.getState().panelVisible).toBe(false);
  expect(calls('lan_chat_mark_read')).toHaveLength(0);

  rerender(<LanTransferPanel active />);
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('lan_chat_mark_read', { contact: 'bravo' }));
  expect(useLanTransferStore.getState().panelVisible).toBe(true);
});
