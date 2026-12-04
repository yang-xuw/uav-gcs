import { open } from '@tauri-apps/plugin-dialog';
import { Clipboard, FolderOpen } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  decideAutomationPermissionRequest, getAutomationStatus, grantAutomationClient, onAutomationPermissionRequested,
  reviewAutomationPermissionRequest, revokeAutomationClient, startAutomationServer, stopAutomationServer, updateAutomationClient,
} from '../services/automation/bridge';
import {
  AUTOMATION_SCOPES, type AutomationClient, type AutomationClientOptions, type AutomationPermissionRequest,
  type AutomationPermissionReview, type AutomationScope, type AutomationStatus,
} from '../services/automation/types';
import { showToast } from '../store/useToastStore';
import Button from './ui/Button';

const scopeLabels: Record<AutomationScope, string> = {
  workspace: 'Workspace and settings',
  data: 'Session data and files',
  connection: 'Connections',
  device_read: 'Device information and log download',
  device_maintenance: 'Device maintenance and control',
};
const inputClass = 'min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-slate-200 outline-none focus:border-emerald-600';

function displayError(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

type Perform = (action: () => Promise<void>) => Promise<void>;

function CredentialForm({ client, defaultDirectory, busy, perform, onSave, onCancel }: {
  client?: AutomationClient;
  defaultDirectory?: string | null;
  busy: boolean;
  perform: Perform;
  onSave: (options: AutomationClientOptions) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(client?.name ?? '');
  const [scopes, setScopes] = useState<AutomationScope[]>(() => [...(client?.scopes ?? AUTOMATION_SCOPES)]);
  const [folderSelection, setFolderSelection] = useState(client?.directories);
  const directories = folderSelection ?? (defaultDirectory ? [defaultDirectory] : []);
  const canSave = !busy && name.trim().length > 0 && (client !== undefined || scopes.length > 0);

  async function addDirectory() {
    const path = await open({ directory: true, multiple: false, title: 'Allow access to a folder' });
    if (path && !directories.includes(path)) setFolderSelection([...directories, path]);
  }

  return (
    <form className="grid gap-3" aria-label={client ? `Edit ${client.name}` : 'New MCP credential'} onSubmit={event => {
      event.preventDefault();
      if (canSave) void perform(() => onSave({ name: name.trim(), scopes, directories }));
    }}>
      <label className="grid gap-1">
        <span>Client name</span>
        <input className={inputClass} value={name} onChange={event => setName(event.target.value)} maxLength={64}
          disabled={busy} placeholder="Local AI client" required />
      </label>
      <fieldset className="grid gap-1.5" disabled={busy}>
        <legend className="mb-1">Permissions</legend>
        {AUTOMATION_SCOPES.map(scope => (
          <label key={scope} className="flex items-start gap-2 text-xs text-slate-400">
            <input type="checkbox" className="mt-0.5 accent-emerald-600" checked={scopes.includes(scope)}
              onChange={event => {
                const enabled = event.target.checked;
                setScopes(current => enabled ? [...current, scope] : current.filter(value => value !== scope));
              }} />
            {scopeLabels[scope]}
          </label>
        ))}
      </fieldset>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Allowed folders</span>
          <Button size="sm" disabled={busy} icon={<FolderOpen size={13} />}
            onClick={() => void perform(addDirectory)}>Choose folder</Button>
        </div>
        {directories.length > 0 && (
          <ul className="space-y-1">
            {[...new Set(directories)].map(path => (
              <li key={path} className="flex items-center justify-between gap-2">
                <bdi dir="ltr" className="min-w-0 break-all text-xs text-slate-400">{path}</bdi>
                <Button size="sm" variant="ghost" disabled={busy}
                  onClick={() => setFolderSelection(directories.filter(value => value !== path))}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={!canSave}>
          {client ? 'Save changes' : 'Authorize client'}
        </Button>
        {onCancel && <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

function PermissionChange({ request, client, review, busy, onReview, onDecision }: {
  request: AutomationPermissionRequest;
  client: AutomationClient;
  review?: AutomationPermissionReview;
  busy: boolean;
  onReview: () => void;
  onDecision: (approved: boolean) => void;
}) {
  const resultingAccess = review ?? request;
  return (
    <li className="grid gap-2 px-3 py-2">
      <p className="break-words font-medium text-slate-200">{client.name}</p>
      {request.reason && <p className="whitespace-pre-wrap break-words text-xs text-slate-400">{request.reason}</p>}
      <div className="grid gap-1 text-xs text-slate-400">
        <div>
          <p className="font-medium text-slate-300">Permissions after approval</p>
          <p>{resultingAccess.scopes.map(scope => scopeLabels[scope]).join(', ') || 'None selected'}</p>
        </div>
        <div>
          <p className="font-medium text-slate-300">{review ? 'Authorized folders after approval' : 'Requested folders'}</p>
          {resultingAccess.directories.length === 0 && <p>No folders</p>}
          {[...new Set(resultingAccess.directories)].map(path => (
            <bdi key={path} dir="ltr" className="block break-all">{path}</bdi>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {review ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onDecision(true)}>Approve</Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={onReview}>Review</Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecision(false)}>Deny</Button>
      </div>
    </li>
  );
}

export default function AutomationSettings() {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newFormVersion, setNewFormVersion] = useState(0);
  const [editing, setEditing] = useState<AutomationClient | null>(null);
  const [review, setReview] = useState<AutomationPermissionReview>();
  const [grant, setGrant] = useState<{ client: AutomationClient; token: string; } | null>(null);
  const refreshVersion = useRef(0);

  const refreshStatus = useCallback(async () => {
    const version = ++refreshVersion.current;
    const current = await getAutomationStatus();
    if (version === refreshVersion.current) setStatus(current);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    function refresh() {
      if (!disposed) void refreshStatus().catch(caught => {
        if (!disposed) setError(displayError(caught));
      });
    }
    void onAutomationPermissionRequested(refresh).then(cleanup => {
      if (disposed) cleanup();
      else { unlisten = cleanup; refresh(); }
    }, refresh);
    return () => {
      disposed = true;
      refreshVersion.current += 1;
      unlisten?.();
    };
  }, [refreshStatus]);

  async function perform(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (caught) {
      setError(displayError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function addClient(options: AutomationClientOptions) {
    setGrant(await grantAutomationClient(options));
    setNewFormVersion(version => version + 1);
    await refreshStatus();
  }

  async function decide(request: AutomationPermissionRequest, approved: boolean) {
    await decideAutomationPermissionRequest(request.id, approved);
    if (review?.id === request.id) setReview(undefined);
    if (approved && editing?.id === request.clientId) setEditing(null);
    await refreshStatus();
    showToast({ tone: 'success', title: approved ? 'MCP permission request approved' : 'MCP permission request denied' });
  }

  async function copyConfiguration() {
    if (!status?.endpoint || !grant) return;
    await navigator.clipboard.writeText(JSON.stringify({
      url: status.endpoint,
      headers: { Authorization: `Bearer ${grant.token}` },
    }, null, 2));
    showToast({ tone: 'success', title: 'MCP configuration copied' });
  }

  const issuedClient = grant && (status?.clients.find(client => client.id === grant.client.id) ?? grant.client);

  return (
    <div className="space-y-4 text-sm text-slate-300" aria-busy={busy}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{status ? (status.endpoint ? 'Running on this computer' : 'Stopped') : error ? 'Unavailable' : 'Loading…'}</span>
        {status?.endpoint ? (
          <Button size="sm" disabled={busy} onClick={() => void perform(async () => {
            await stopAutomationServer();
            setGrant(null);
            setEditing(null);
            setReview(undefined);
            await refreshStatus();
          })}>Stop MCP</Button>
        ) : (
          <Button size="sm" variant="primary" disabled={!status || busy} onClick={() => void perform(async () => {
            await startAutomationServer();
            await refreshStatus();
          })}>Start MCP</Button>
        )}
      </div>

      {status?.endpoint && (
        <>
          <label className="grid gap-1">
            <span>MCP endpoint</span>
            <input readOnly className={`${inputClass} font-mono text-xs`} value={status.endpoint} />
          </label>

          {status.permissionRequests.length > 0 && (
            <section className="space-y-2">
              <h3>Permission requests</h3>
              <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
                {status.permissionRequests.map(request => {
                  const client = status.clients.find(item => item.id === request.clientId);
                  if (!client) return null;
                  return <PermissionChange key={request.id} request={request} client={client}
                    review={review?.id === request.id ? review : undefined} busy={busy}
                    onReview={() => void perform(async () => setReview(await reviewAutomationPermissionRequest(request.id)))}
                    onDecision={approved => void perform(() => decide(request, approved))} />;
                })}
              </ul>
            </section>
          )}

          {status.clients.length > 0 && (
            <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
              {status.clients.map(client => editing?.id === client.id ? (
                <li key={client.id} className="px-3 py-2">
                  <CredentialForm client={editing} busy={busy} perform={perform} onCancel={() => setEditing(null)}
                    onSave={async options => {
                      await updateAutomationClient({ ...editing, ...options });
                      setEditing(null);
                      await refreshStatus();
                    }} />
                </li>
              ) : (
                <li key={client.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-medium text-slate-200">{client.name}</div>
                    <p className="mt-0.5 text-xs text-slate-500">{client.scopes.map(scope => scopeLabels[scope]).join(', ') || 'No permissions selected'}</p>
                    {[...new Set(client.directories)].map(path => (
                      <bdi key={path} dir="ltr" className="mt-0.5 block break-all text-xs text-slate-500">{path}</bdi>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" disabled={busy} onClick={() => setEditing(client)}>Edit</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void perform(async () => {
                      await revokeAutomationClient(client.id);
                      if (grant?.client.id === client.id) setGrant(null);
                      await refreshStatus();
                    })}>Revoke</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {issuedClient && (
            <div className="space-y-2 rounded-lg border border-emerald-800/60 p-3">
              <p className="text-xs">Copy the configuration for {issuedClient.name}. The credential remains valid until you revoke it.</p>
              <Button size="sm" icon={<Clipboard size={13} />} disabled={busy}
                onClick={() => void perform(copyConfiguration)}>Copy configuration</Button>
            </div>
          )}

          <CredentialForm key={newFormVersion} defaultDirectory={status.defaultDirectory} busy={busy}
            perform={perform} onSave={addClient} />
        </>
      )}
      {error && <p role="alert" className="break-words text-xs text-red-400">{error}</p>}
    </div>
  );
}
