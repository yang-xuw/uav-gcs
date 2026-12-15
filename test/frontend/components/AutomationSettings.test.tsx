import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import AutomationSettings from '@src/components/AutomationSettings';
import { AUTOMATION_SCOPES, type AutomationClient, type AutomationStatus } from '@src/services/automation/types';

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown; }) => void>(),
}));

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: native.invoke,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (event: string, received: (event: { payload: unknown; }) => void) => {
    native.listeners.set(event, received);
    return Promise.resolve(() => { native.listeners.delete(event); });
  },
}));

const existing: AutomationClient = { id: 'paired', revision: 4, name: 'Paired AI', scopes: ['data'] };
let status: AutomationStatus;
const emit = (event: string, payload: unknown = null) => native.listeners.get(event)?.({ payload });

beforeEach(() => {
  native.invoke.mockReset();
  native.listeners.clear();
  status = { endpoint: 'http://127.0.0.1:32123/mcp', clients: [existing], permissionRequests: [] };
  native.invoke.mockImplementation(async (command: string, args) => {
    if (command === 'mcp_status') return status;
    if (command === 'mcp_grant_client') {
      const client: AutomationClient = { ...args, id: `new-${status.clients.length}`, revision: 0 };
      status = { ...status, clients: [...status.clients, client] };
      return { client, token: 'issued-credential-for-test' };
    }
    if (command === 'mcp_update_client') {
      status = { ...status, clients: status.clients.map(client => client.id === args.id ? { ...args, revision: args.revision + 1 } : client) };
      return status;
    }
    if (command === 'mcp_decide_permission_request') {
      status = { ...status, permissionRequests: [] };
      return status;
    }
    throw new Error(`Unexpected command ${command}`);
  });
});

it('preselects every scope for new credentials and has no folder selection', async () => {
  render(<AutomationSettings />);
  const form = within(await screen.findByRole('form', { name: 'New MCP credential' }));
  expect(form.getAllByRole('checkbox', { checked: true })).toHaveLength(AUTOMATION_SCOPES.length);
  expect(form.getByRole('checkbox', { name: 'LAN Transfer' })).toBeTruthy();
  expect(form.getByRole('checkbox', { name: 'AI access management' })).toBeTruthy();
  expect(form.queryByRole('button', { name: 'Choose folder' })).toBeNull();
  fireEvent.change(form.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Logger' } });
  fireEvent.click(form.getByRole('button', { name: 'Authorize client' }));
  await screen.findByText('Logger', { exact: true });
  expect(native.invoke).toHaveBeenCalledWith('mcp_grant_client', { name: 'Logger', scopes: [...AUTOMATION_SCOPES] });
});

it('loads the existing credential options and saves changes to that credential', async () => {
  render(<AutomationSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const form = within(screen.getByRole('form', { name: 'Edit Paired AI' }));
  expect(form.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
  fireEvent.change(form.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Log reader' } });
  fireEvent.click(form.getByRole('checkbox', { name: 'Device information and log download' }));
  fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Log reader', { exact: true });
  expect(native.invoke).toHaveBeenCalledWith('mcp_update_client', {
    id: existing.id, revision: existing.revision, name: 'Log reader', scopes: ['data', 'device_read'],
  });
  expect(native.invoke).not.toHaveBeenCalledWith('mcp_grant_client', expect.anything());
});

it('approves or denies a pending permission request directly', async () => {
  render(<AutomationSettings />);
  await screen.findByRole('button', { name: 'Edit' });
  const proposal = { id: 'request-a', clientId: existing.id, reason: 'Download a log', scopes: ['data', 'device_read'], state: 'pending' } as const;
  status = { ...status, permissionRequests: [{ ...proposal, scopes: [...proposal.scopes] }] };
  emit('mcp-permission-requested', { clientName: existing.name });
  expect(await screen.findByText('Download a log')).toBeTruthy();
  expect(screen.getByText('Session data and files, Device information and log download')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('mcp_decide_permission_request', { id: 'request-a', approved: true }));
  await waitFor(() => expect(screen.queryByText('Download a log')).toBeNull());

  status = { ...status, permissionRequests: [{ ...proposal, id: 'request-b', scopes: [] }] };
  emit('mcp-permission-requested', { clientName: existing.name });
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('mcp_decide_permission_request', { id: 'request-b', approved: false }));
});

it('refreshes when an MCP client changes credentials', async () => {
  render(<AutomationSettings />);
  await screen.findByText('Paired AI', { exact: true });
  status = { ...status, clients: [...status.clients, { id: 'made-by-ai', revision: 0, name: 'Helper agent', scopes: ['workspace'] }] };
  emit('mcp-access-changed');
  expect(await screen.findByText('Helper agent', { exact: true })).toBeTruthy();
});
