import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import AutomationSettings from '@src/components/AutomationSettings';
import { AUTOMATION_SCOPES, type AutomationClient, type AutomationStatus } from '@src/services/automation/types';

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  open: vi.fn(),
  permissionRequested: undefined as ((event: { payload: { clientName: string; }; }) => void) | undefined,
}));

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), invoke: native.invoke,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: (_event: string, received: NonNullable<typeof native.permissionRequested>) => {
    native.permissionRequested = received;
    return Promise.resolve(() => { native.permissionRequested = undefined; });
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: native.open }));

const defaultDirectory = '/documents/uav-gcs';
const existing: AutomationClient = {
  id: 'paired', revision: 4, name: 'Paired AI', scopes: ['data'], directories: ['/approved'],
};
let status: AutomationStatus;

beforeEach(() => {
  native.invoke.mockReset();
  native.open.mockReset();
  status = { endpoint: 'http://127.0.0.1:32123/mcp', defaultDirectory, clients: [existing], permissionRequests: [] };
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
    if (command === 'mcp_review_permission_request') return { id: args.id, scopes: ['data', 'device_read'], directories: ['/resolved'] };
    if (command === 'mcp_decide_permission_request') {
      status = { ...status, permissionRequests: [] };
      return status;
    }
    throw new Error(`Unexpected command ${command}`);
  });
});

it('preselects all scopes and the app documents directory for new credentials', async () => {
  render(<AutomationSettings />);
  const form = within(await screen.findByRole('form', { name: 'New MCP credential' }));
  expect(form.getAllByRole('checkbox', { checked: true })).toHaveLength(AUTOMATION_SCOPES.length);
  expect(form.getByText(defaultDirectory)).toBeTruthy();
  fireEvent.change(form.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Logger' } });
  fireEvent.click(form.getByRole('button', { name: 'Authorize client' }));
  await screen.findByText('Logger', { exact: true });
  expect(native.invoke).toHaveBeenCalledWith('mcp_grant_client', {
    name: 'Logger', scopes: [...AUTOMATION_SCOPES], directories: [defaultDirectory],
  });
  const nextForm = within(screen.getByRole('form', { name: 'New MCP credential' }));
  fireEvent.click(nextForm.getByRole('button', { name: 'Remove' }));
  fireEvent.change(nextForm.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Second AI' } });
  fireEvent.click(nextForm.getByRole('button', { name: 'Authorize client' }));
  await screen.findByText('Second AI', { exact: true });
  expect(native.invoke).toHaveBeenCalledWith('mcp_grant_client', {
    name: 'Second AI', scopes: [...AUTOMATION_SCOPES], directories: [],
  });
});

it('loads the existing credential options and saves changes to that credential', async () => {
  native.open.mockResolvedValue('/logs');
  render(<AutomationSettings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const form = within(screen.getByRole('form', { name: 'Edit Paired AI' }));
  expect(form.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
  expect(form.getByText('/approved')).toBeTruthy();
  expect(form.queryByText(defaultDirectory)).toBeNull();
  fireEvent.change(form.getByRole('textbox', { name: 'Client name' }), { target: { value: 'Log reader' } });
  fireEvent.click(form.getByRole('checkbox', { name: 'Device information and log download' }));
  fireEvent.click(form.getByRole('button', { name: 'Remove' }));
  fireEvent.click(form.getByRole('button', { name: 'Choose folder' }));
  await form.findByText('/logs');
  fireEvent.click(form.getByRole('button', { name: 'Save changes' }));
  await screen.findByText('Log reader', { exact: true });
  expect(native.invoke).toHaveBeenCalledWith('mcp_update_client', {
    id: existing.id, revision: existing.revision, name: 'Log reader', directories: ['/logs'], scopes: ['data', 'device_read'],
  });
  expect(native.invoke).not.toHaveBeenCalledWith('mcp_grant_client', expect.anything());
});

it('displays pending permission requests and waits for a deliberate approve or deny', async () => {
  render(<AutomationSettings />);
  await screen.findByRole('button', { name: 'Edit' });
  const proposal = {
    id: 'request-a', clientId: existing.id, reason: 'Download a log', scopes: ['data', 'device_read'],
    directories: ['/requested'], state: 'pending',
  } as const;
  status = { ...status, permissionRequests: [{ ...proposal, scopes: [...proposal.scopes], directories: [...proposal.directories] }] };
  native.permissionRequested?.({ payload: { clientName: existing.name } });
  expect(await screen.findByText('Download a log')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(native.invoke).not.toHaveBeenCalledWith('mcp_decide_permission_request', expect.anything());

  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(await screen.findByText('/resolved')).toBeTruthy();
  expect(native.invoke).not.toHaveBeenCalledWith('mcp_decide_permission_request', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('mcp_decide_permission_request', { id: 'request-a', approved: true }));
  await waitFor(() => expect(screen.queryByText('Download a log')).toBeNull());

  status = { ...status, permissionRequests: [{ ...proposal, id: 'request-b', scopes: [], directories: [] }] };
  native.permissionRequested?.({ payload: { clientName: existing.name } });
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('mcp_decide_permission_request', { id: 'request-b', approved: false }));
});
