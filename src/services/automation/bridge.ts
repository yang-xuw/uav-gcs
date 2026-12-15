import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { appendAppLog } from '../../store/useAppLogStore';
import { useAppPreferencesStore } from '../../store/useAppPreferencesStore';
import { showToast } from '../../store/useToastStore';
import { initializeConnectionProfiles } from '../connectionProfiles';
import type {
  AutomationCall, AutomationClient, AutomationClientOptions, AutomationNavigation, AutomationStatus,
} from './types';

let bridgeReady: Promise<void> | undefined;
let runtime: Promise<typeof import('./runtime')> | undefined;
let starting: { registration: Promise<void>; result: Promise<AutomationStatus>; } | undefined;

function loadRuntime() {
  return runtime ??= import('./runtime').catch((error: unknown) => {
    runtime = undefined;
    throw error;
  });
}

export async function getAutomationStatus(): Promise<AutomationStatus> {
  await starting?.result.catch(() => {});
  return invoke('mcp_status');
}

function ensureAutomationServerStarted(): Promise<AutomationStatus> {
  const registration = bridgeReady;
  if (!registration) return Promise.reject(new Error('The uav-gcs automation bridge is unavailable.'));
  if (starting?.registration === registration) return starting.result;

  const result = (async () => {
    await registration;
    await initializeConnectionProfiles();
    const { toolDefinitions } = await loadRuntime();
    if (bridgeReady !== registration) throw new Error('The automation window was closed during startup.');
    await invoke('mcp_register_tools', { tools: toolDefinitions });
    if (bridgeReady !== registration) throw new Error('The automation window was closed during startup.');
    return invoke<AutomationStatus>('mcp_start');
  })().finally(() => {
    if (starting?.result === result) starting = undefined;
  });
  starting = { registration, result };
  return result;
}

export async function startAutomationServer(): Promise<AutomationStatus> {
  const status = await ensureAutomationServerStarted();
  useAppPreferencesStore.getState().updatePreferences({ mcpAutoStart: true });
  return status;
}

export async function stopAutomationServer(): Promise<AutomationStatus> {
  await starting?.result.catch(() => {});
  const status = await invoke<AutomationStatus>('mcp_stop');
  useAppPreferencesStore.getState().updatePreferences({ mcpAutoStart: false });
  return status;
}

export function grantAutomationClient(options: AutomationClientOptions): Promise<{ client: AutomationClient; token: string; }> {
  return invoke('mcp_grant_client', { ...options });
}

export function revokeAutomationClient(id: string): Promise<AutomationStatus> {
  return invoke('mcp_revoke_client', { id });
}

export function updateAutomationClient(client: AutomationClient): Promise<AutomationStatus> {
  return invoke('mcp_update_client', { ...client });
}

export function decideAutomationPermissionRequest(id: string, approved: boolean): Promise<AutomationStatus> {
  return invoke('mcp_decide_permission_request', { id, approved });
}

function listenInMainWindow<T>(event: string, receive: (payload: T) => void) {
  return listen<T>(event, ({ payload }) => receive(payload), { target: { kind: 'WebviewWindow', label: 'main' } });
}

export function onAutomationPermissionRequested(receive: (request: { clientName: string; }) => void) {
  return listenInMainWindow('mcp-permission-requested', receive);
}

/** An MCP client with the access scope changed credentials or decided a request. */
export function onAutomationAccessChanged(receive: () => void) {
  return listenInMainWindow('mcp-access-changed', receive);
}

function errorMessage(caught: unknown): string {
  return caught instanceof Error ? caught.message : typeof caught === 'string' ? caught : 'Automation request failed.';
}

export function attachAutomationBridge(navigation: AutomationNavigation): (() => void) | undefined {
  if (!isTauri()) return undefined;

  const calls = new Map<string, { clientId: string; controller: AbortController; }>();
  const unlisten: Array<() => void> = [];
  let disposed = false;

  async function dispatch(call: AutomationCall) {
    if (disposed || calls.has(call.id)) return;
    const controller = new AbortController();
    const signal = controller.signal;
    calls.set(call.id, { clientId: call.clientId, controller });
    let reply: { result: unknown; } | { error: string; };
    try {
      const { executeTool } = await loadRuntime();
      signal.throwIfAborted();
      reply = { result: await executeTool(call, navigation, signal) ?? null };
    } catch (error) {
      reply = { error: errorMessage(error) };
    }
    try {
      if (!signal.aborted) await invoke('mcp_finish_call', { id: call.id, ...reply });
    } catch (error) {
      if (!signal.aborted) appendAppLog({ level: 'warn', scope: 'mcp', message: errorMessage(error) });
    } finally {
      calls.delete(call.id);
    }
  }

  function revoke(clientId?: string) {
    for (const call of calls.values()) {
      if (clientId === undefined || call.clientId === clientId) call.controller.abort();
    }
    if (runtime) void runtime.then(module => module.revokeClientTasks(clientId), () => {});
  }

  function register<T>(event: string, receive: (payload: T) => void): Promise<void> {
    return listenInMainWindow<T>(event, payload => {
      if (!disposed) receive(payload);
    }).then(unsubscribe => {
      if (disposed) unsubscribe();
      else unlisten.push(unsubscribe);
    });
  }

  const registration = Promise.all([
    register<AutomationCall>('mcp-tool-call', call => { void dispatch(call); }),
    register<{ id: string; }>('mcp-call-cancelled', ({ id }) => calls.get(id)?.controller.abort()),
    register<{ id: string; }>('mcp-client-revoked', ({ id }) => revoke(id)),
    register<{ id: string; }>('mcp-client-access-reduced', ({ id }) => revoke(id)),
    register<{ clientName: string; }>('mcp-permission-requested', ({ clientName }) => showToast({
      title: 'MCP permission request',
      message: `Review ${clientName}’s request in Settings → AI access.`,
    })),
    register<unknown>('mcp-stopped', () => revoke()),
  ]).then(() => {});
  bridgeReady = registration;
  const startup = useAppPreferencesStore.getState().preferences.mcpAutoStart ? ensureAutomationServerStarted() : registration;
  void startup.catch(error => {
    if (!disposed) appendAppLog({ level: 'warn', scope: 'mcp', message: errorMessage(error) });
  });

  return () => {
    disposed = true;
    if (bridgeReady === registration) bridgeReady = undefined;
    for (const unsubscribe of unlisten) unsubscribe();
    revoke();
  };
}
