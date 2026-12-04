import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationNavigation, AutomationStatus } from '@src/services/automation/types';
import { DEFAULT_APP_PREFERENCES, loadAppPreferences } from '@src/services/appPreferences';
import { useAppPreferencesStore } from '@src/store/useAppPreferencesStore';

const desktop = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown; }) => void>(),
}));

vi.mock('@tauri-apps/api/core', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke: desktop.invoke,
}));

vi.mock('@tauri-apps/api/event', async (original) => ({
  ...await original<typeof import('@tauri-apps/api/event')>(),
  listen: (event: string, receive: (event: { payload: unknown; }) => void) => {
    desktop.listeners.set(event, receive);
    return Promise.resolve(() => desktop.listeners.delete(event));
  },
}));

vi.mock('@src/services/theme', () => ({ applyTheme: vi.fn() }));

import { attachAutomationBridge, getAutomationStatus, stopAutomationServer } from '@src/services/automation/bridge';

const status: AutomationStatus = {
  endpoint: 'http://127.0.0.1:32123/mcp',
  defaultDirectory: '/documents/uav-gcs',
  clients: [{ id: 'test-client', revision: 0, name: 'Test client', scopes: ['workspace'], directories: [] }],
  permissionRequests: [],
};
const navigation: AutomationNavigation = { selectSection: vi.fn(), selectTool: vi.fn(), openSettings: vi.fn() };
let detach: (() => void) | undefined;

function dispatch(id: string, args: unknown) {
  desktop.listeners.get('mcp-tool-call')?.({
    payload: { id, name: 'workspace_select', arguments: args, clientId: 'test-client', clientName: 'Test client' },
  });
}

beforeEach(async () => {
  useAppPreferencesStore.setState({ preferences: DEFAULT_APP_PREFERENCES });
  desktop.invoke.mockImplementation((command: string) => {
    if (command === 'mcp_register_tools' || command === 'mcp_finish_call') return Promise.resolve();
    if (command === 'mcp_status' || command === 'mcp_start') return Promise.resolve(status);
    if (command === 'mcp_stop') return Promise.resolve({ endpoint: null, clients: [], defaultDirectory: null, permissionRequests: [] });
    throw new Error(`Unexpected native command ${command}`);
  });
  detach = attachAutomationBridge(navigation);
  expect(await getAutomationStatus()).toEqual(status);
}, 20_000);

afterEach(() => {
  detach?.();
  desktop.listeners.clear();
});

describe('the desktop MCP bridge', () => {
  it('registers the real catalog and routes a validated tool call to the active workspace', async () => {
    expect(desktop.invoke.mock.calls.filter(([command]) => command === 'mcp_start')).toHaveLength(1);
    expect(desktop.invoke).toHaveBeenCalledWith('mcp_register_tools', {
      tools: expect.arrayContaining([
        expect.objectContaining({ name: 'workspace_select', scope: 'workspace', inputSchema: expect.objectContaining({ type: 'object' }) }),
        expect.objectContaining({ name: 'device_parameter_set', scope: 'device_maintenance' }),
        expect.objectContaining({ name: 'device_raw_transmission_send', scope: 'device_maintenance' }),
        expect.objectContaining({ name: 'device_firmware_maintenance', scope: 'device_maintenance' }),
        expect.objectContaining({ name: 'document_set_loaded', scope: 'data' }),
        expect.objectContaining({ name: 'task_status' }),
      ]),
    });
    dispatch('view', { section: 'tools', tool: 'diagnostics' });
    await vi.waitFor(() => expect(desktop.invoke).toHaveBeenCalledWith('mcp_finish_call', {
      id: 'view', result: { section: 'tools', tool: 'diagnostics' },
    }), { timeout: 4_000 });
    expect(navigation.selectTool).toHaveBeenCalledWith('diagnostics');
  });

  it('rejects extra arguments before applying a workspace change', async () => {
    dispatch('invalid-view', { section: 'tools', unexpected: true });
    await vi.waitFor(() => expect(desktop.invoke).toHaveBeenCalledWith('mcp_finish_call', {
      id: 'invalid-view', error: expect.stringContaining('Invalid tool arguments'),
    }), { timeout: 4_000 });
    expect(navigation.selectTool).not.toHaveBeenCalled();
  });

  it('rejects a request whose access ended before WebView execution', async () => {
    desktop.invoke.mockResolvedValueOnce({ ...status, clients: [] });
    dispatch('revoked', { section: 'tools', tool: 'diagnostics' });
    await vi.waitFor(() => expect(desktop.invoke).toHaveBeenCalledWith('mcp_finish_call', {
      id: 'revoked', error: 'MCP client access ended.',
    }), { timeout: 4_000 });
    expect(navigation.selectTool).not.toHaveBeenCalled();
  });

  it('keeps automatic startup disabled after a user stops MCP', async () => {
    await stopAutomationServer();
    detach?.();
    useAppPreferencesStore.setState({ preferences: loadAppPreferences() });
    desktop.invoke.mockClear();
    detach = attachAutomationBridge(navigation);
    await getAutomationStatus();
    expect(useAppPreferencesStore.getState().preferences.mcpAutoStart).toBe(false);
    expect(desktop.invoke).not.toHaveBeenCalledWith('mcp_start');
  });
});
