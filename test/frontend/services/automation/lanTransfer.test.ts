import type { LanChatEntry, LanTransferStatus } from '@src/models/lanTransfer';
import { executeTool } from '@src/services/automation/runtime';
import type { AutomationNavigation } from '@src/services/automation/types';
import { useLanTransferStore } from '@src/store/useLanTransferStore';
import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: native.invoke,
}));

const clientId = 'lan-client';
const navigation: AutomationNavigation = { selectSection: vi.fn(), selectTool: vi.fn(), openSettings: vi.fn() };
let status: LanTransferStatus;
let share: LanTransferStatus['share'];
let transfers: LanTransferStatus['transfers'];

function run(name: string, args: Record<string, unknown> = {}) {
  return executeTool({ id: crypto.randomUUID(), name, arguments: args, clientId, clientName: 'LAN test' }, navigation, new AbortController().signal);
}

const message = (index: number): LanChatEntry => ({
  kind: 'message', id: `m${index}`, direction: 'incoming', text: `hello ${index}`, atMs: index, delivery: 'delivered',
} as LanChatEntry);

beforeEach(() => {
  useLanTransferStore.setState(useLanTransferStore.getInitialState(), true);
  share = null;
  transfers = [];
  status = {
    name: 'Bench', receiving: true, port: 41234, interfaces: [{ name: 'eth0', ip: '192.168.1.5' }], qrRows: ['x'],
    contacts: [{ id: 'peer', name: 'Field laptop', online: true, chat: true, unread: 2, addresses: ['192.168.1.9:41234'] }],
    transfers: [], share: null, shareRevision: 0, browserDownloads: [],
  } as unknown as LanTransferStatus;
  native.invoke.mockReset().mockImplementation(async (command: string, args: Record<string, unknown>) => {
    switch (command) {
      case 'mcp_status': return { endpoint: 'http://127.0.0.1:32123/mcp', clients: [{ id: clientId, name: 'LAN test', scopes: ['lan_transfer'] }] };
      case 'lan_transfer_status': return { ...status, share, transfers };
      case 'lan_chat_history': return Array.from({ length: 5 }, (_, index) => message(index));
      case 'lan_chat_send_files': {
        transfers = [{ id: 't1', direction: 'outgoing' } as LanTransferStatus['transfers'][number]];
        return;
      }
      case 'lan_transfer_describe_paths': return (args.paths as string[]).map(path => ({ path, name: path, bytes: 4, modifiedAtMs: 1 }));
      case 'lan_transfer_share': {
        share = { url: 'http://192.168.1.5:41234/s/token', expiresAtMs: 99, name: 'log.ulg' } as LanTransferStatus['share'];
        return;
      }
      case 'lan_transfer_stop_share': {
        share = null;
        return;
      }
      case 'lan_chat_send_message': case 'lan_chat_set_alias': case 'lan_chat_mark_read': return;
      default: throw new Error(`Unexpected native command ${command}`);
    }
  });
});

it('reports status without the QR code and pages conversation history from the newest entry', async () => {
  const result = await run('lan_status');
  expect(result).toMatchObject({ name: 'Bench', contacts: [{ id: 'peer', unread: 2 }] });
  expect(result).not.toHaveProperty('qrRows');
  await expect(run('lan_history', { contactId: 'peer', limit: 2 })).resolves.toMatchObject({
    total: 5, entries: [{ id: 'm3' }, { id: 'm4' }], olderOffset: 2,
  });
  await expect(run('lan_history', { contactId: 'peer', offset: 4, limit: 2 })).resolves.toMatchObject({
    entries: [{ id: 'm0' }], olderOffset: null,
  });
});

it('sends messages and files and updates a contact', async () => {
  await run('lan_send_message', { contactId: 'peer', text: 'ready' });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_message', { contact: 'peer', text: 'ready' });
  await expect(run('lan_send_files', { contactId: 'peer', paths: ['/logs/flight.ulg'] })).resolves.toEqual({ contactId: 'peer', transferIds: ['t1'] });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_send_files', { contact: 'peer', paths: ['/logs/flight.ulg'] });
  await run('lan_contact_update', { contactId: 'peer', alias: 'Field', markRead: true });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_set_alias', { contact: 'peer', alias: 'Field' });
  expect(native.invoke).toHaveBeenCalledWith('lan_chat_mark_read', { contact: 'peer' });
});

it('shares files through a browser link and stops sharing', async () => {
  await expect(run('lan_browser_share', { paths: ['/logs/log.ulg'] })).resolves.toMatchObject({
    sharing: true, url: 'http://192.168.1.5:41234/s/token', paths: ['/logs/log.ulg'],
  });
  expect(native.invoke).toHaveBeenCalledWith('lan_transfer_share', { address: '192.168.1.5', paths: ['/logs/log.ulg'], revision: 1 });
  await expect(run('lan_browser_share', { stop: true })).resolves.toMatchObject({ sharing: false, url: null });
  await expect(run('lan_browser_share', {})).rejects.toThrow('paths to share or stop');
});

it('is unavailable without the LAN Transfer scope', async () => {
  native.invoke.mockImplementation(async (command: string) => command === 'mcp_status'
    ? { endpoint: 'x', clients: [{ id: clientId, name: 'LAN test', scopes: ['workspace'] }] } : undefined);
  await expect(run('lan_status')).rejects.toThrow('MCP client access ended');
});
