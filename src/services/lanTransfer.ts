import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { lanAddress, type LanChatEntry, type LanContact, type LanSource, type LanTransferStatus, type TransferDirection } from '../models/lanTransfer';
import { appendAppLog } from '../store/useAppLogStore';
import { useLanTransferStore } from '../store/useLanTransferStore';
import { showToast } from '../store/useToastStore';

const PREVIEW_LENGTH = 120;

/** Keeps the LAN status current for the whole app and announces activity outside the open conversation. */
export function watchLanTransfers(openConversation?: (contactId: string | null) => void): (() => void) | undefined {
  if (!isTauri()) return undefined;
  let disposed = false;
  let dirty = false;
  let loading = false;
  let unlisten: (() => void) | undefined;
  let fallbackTimer: number | undefined;
  const refresh = async () => {
    dirty = true;
    if (loading) return;
    loading = true;
    while (dirty && !disposed) {
      dirty = false;
      try {
        const status = await invoke<LanTransferStatus>('lan_transfer_status');
        if (disposed) break;
        const previousState = useLanTransferStore.getState();
        useLanTransferStore.setState({ status, error: null });
        if (!previousState.shareRequest?.stopped
          && lanAddress(previousState.status, previousState.preferredIp) !== lanAddress(status, previousState.preferredIp)) {
          void syncBrowserShare();
        }
        // Unread counts that existed before this window started are shown as badges, not announced.
        if (previousState.status) announce(previousState.status, status, openConversation);
      } catch (error) {
        if (!disposed) useLanTransferStore.setState({ error: String(error) });
      }
    }
    loading = false;
  };
  void (async () => {
    try {
      const cleanup = await listen('lan-transfer-changed', () => { void refresh(); });
      if (disposed) { cleanup(); return; }
      unlisten = cleanup;
    } catch (error) {
      if (!disposed) {
        useLanTransferStore.setState({ error: String(error) });
        fallbackTimer = window.setInterval(() => { void refresh(); }, 1000);
      }
    }
    await refresh();
  })();
  return () => {
    disposed = true;
    unlisten?.();
    window.clearInterval(fallbackTimer);
  };
}

function announce(previous: LanTransferStatus, status: LanTransferStatus, openConversation?: (contactId: string | null) => void): void {
  const before = new Map(previous.contacts.map(contact => [contact.id, contact.unread]));
  const arrived = status.contacts.filter(contact => contact.unread > (before.get(contact.id) ?? 0)
    && contact.last?.direction === 'incoming' && !isLanConversationVisible(contact.id));
  if (arrived.length === 0) return;
  const [first] = arrived;
  const single = arrived.length === 1;
  const actionLabel = single ? 'Open conversation' : 'Open LAN Transfer';
  showToast({
    title: single ? first.name : `New activity from ${arrived.length} computers`,
    message: single ? lastEntryText(first) : arrived.map(contact => contact.name).join(', '),
    durationMs: 12000,
    action: openConversation ? { label: actionLabel, run: () => openConversation(single ? first.id : null) } : undefined,
  });
  void invoke('lan_transfer_play_notification').catch(error => {
    appendAppLog({ level: 'warn', scope: 'lan-transfer', message: `Could not play notification: ${String(error)}` });
  });
}

export function lastEntryText(contact: LanContact): string {
  const last = contact.last;
  if (!last) return '';
  const text = last.text.length > PREVIEW_LENGTH ? `${last.text.slice(0, PREVIEW_LENGTH)}…` : last.text;
  return last.kind === 'transfer' ? `Sent ${text}` : text;
}

export function isLanConversationVisible(contactId: string): boolean {
  const { panelVisible, activeContactId } = useLanTransferStore.getState();
  return panelVisible && activeContactId === contactId && document.visibilityState !== 'hidden' && document.hasFocus();
}

export function openLanConversation(contactId: string | null): void {
  if (contactId) useLanTransferStore.setState({ activeContactId: contactId });
}

const historyJobs = new Map<string, { dirty: boolean; }>();

/** Loads a conversation when its revision differs from the entries already shown. */
export function syncLanHistory(contactId: string): void {
  const running = historyJobs.get(contactId);
  if (running) {
    running.dirty = true;
    return;
  }
  const job = { dirty: true };
  historyJobs.set(contactId, job);
  void (async () => {
    while (job.dirty) {
      job.dirty = false;
      const { status, histories } = useLanTransferStore.getState();
      const revision = status?.contacts.find(contact => contact.id === contactId)?.revision ?? 0;
      const current = histories[contactId];
      if (current && current.revision === revision && !current.error) continue;
      let next;
      try {
        const entries = await invoke<LanChatEntry[]>('lan_chat_history', { contact: contactId });
        next = { revision, entries, error: null };
      } catch (error) {
        next = { revision, entries: current?.entries ?? [], error: String(error) };
      }
      useLanTransferStore.setState(state => ({ histories: { ...state.histories, [contactId]: next } }));
    }
    historyJobs.delete(contactId);
  })();
}

export function setLanDraft(contactId: string, text: string): void {
  useLanTransferStore.setState(state => ({ drafts: { ...state.drafts, [contactId]: text } }));
}

const marking = new Set<string>();

export function markLanRead(contactId: string): void {
  if (marking.has(contactId)) return;
  marking.add(contactId);
  void invoke('lan_chat_mark_read', { contact: contactId })
    .catch(error => appendAppLog({ level: 'warn', scope: 'lan-transfer', message: `Could not mark conversation read: ${String(error)}` }))
    .finally(() => marking.delete(contactId));
}

export function sendLanMessage(contactId: string, text: string): Promise<void> {
  return invoke('lan_chat_send_message', { contact: contactId, text });
}

export function retryLanMessage(contactId: string, id: string): Promise<void> {
  return invoke('lan_chat_retry_message', { contact: contactId, id });
}

export async function chooseLanPaths(directory: boolean): Promise<string[]> {
  const selected = await open({ directory, multiple: true, title: directory ? 'Choose folders to send' : 'Choose files to send' });
  return Array.isArray(selected) ? selected : selected ? [selected] : [];
}

export function setLanAttachments(contactId: string, sources: LanSource[]): void {
  useLanTransferStore.setState(state => ({ attachments: { ...state.attachments, [contactId]: sources } }));
}

/** Adds files or folders to a conversation's composer; they are sent with the next Send. */
export async function attachLanPaths(contactId: string, paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const described = await invoke<LanSource[]>('lan_transfer_describe_paths', { paths });
  const sources = new Map((useLanTransferStore.getState().attachments[contactId] ?? []).map(source => [source.path, source]));
  for (const source of described) sources.set(source.path, source);
  setLanAttachments(contactId, [...sources.values()]);
}

export async function chooseLanAttachments(contactId: string, directory: boolean): Promise<void> {
  await attachLanPaths(contactId, await chooseLanPaths(directory));
}

export function sendLanFiles(contactId: string, paths: string[]): Promise<void> {
  return invoke('lan_chat_send_files', { contact: contactId, paths });
}

export function acceptLanTransfer(contactId: string, id: string, destination: string | null = null): Promise<void> {
  return invoke('lan_chat_accept_transfer', { contact: contactId, id, destination });
}

export function chooseTransferDestination(): Promise<string | null> {
  return open({ directory: true, multiple: false, title: 'Choose where to save the transfer' });
}

export function cancelLanTransfer(id: string, direction: TransferDirection): Promise<void> {
  return invoke('lan_transfer_cancel', { id, direction });
}

export function retryLanTransfer(id: string): Promise<void> {
  return invoke('lan_transfer_retry', { id });
}

export function openLanTransfer(contactId: string, id: string): Promise<void> {
  return invoke('lan_chat_open_transfer', { contact: contactId, id });
}

/** Opens a contact's receive folder, or the records folder for no contact. */
export function openLanFolder(contactId: string | null): Promise<void> {
  return invoke('lan_chat_open_folder', { contact: contactId });
}

export function setLanAlias(contactId: string, alias: string): Promise<void> {
  return invoke('lan_chat_set_alias', { contact: contactId, alias });
}

export function setLanAutoReceive(contactId: string, enabled: boolean): Promise<void> {
  return invoke('lan_chat_set_auto_receive', { contact: contactId, enabled });
}

export function addLanContact(address: string): Promise<string> {
  return invoke('lan_chat_add_address', { address });
}

export function setLanReceiving(enabled: boolean): Promise<void> {
  return invoke('lan_transfer_set_receiving', { enabled });
}

export async function addLanSources(directory: boolean): Promise<void> {
  const paths = await chooseLanPaths(directory);
  if (paths.length === 0) return;
  const described = await invoke<LanSource[]>('lan_transfer_describe_paths', { paths });
  const sources = new Map(useLanTransferStore.getState().sources.map(source => [source.path, source]));
  for (const source of described) sources.set(source.path, source);
  setLanSources([...sources.values()]);
}

export function setLanSources(sources: LanSource[]): void {
  useLanTransferStore.setState({ sources });
  void syncBrowserShare();
}

export function setLanAddress(ip: string): void {
  useLanTransferStore.setState({ preferredIp: ip });
  void syncBrowserShare();
}

export function stopLanShare(): void {
  void syncBrowserShare('stop');
}

export function renewLanShare(): void {
  void syncBrowserShare('renew');
}

async function syncBrowserShare(action: 'sync' | 'renew' | 'stop' = 'sync'): Promise<void> {
  const { status, sources, preferredIp, shareRequest } = useLanTransferStore.getState();
  if (!status) return;
  const address = lanAddress(status, preferredIp);
  const paths = sources.map(source => source.path);
  const key = paths.length > 0
    ? JSON.stringify([address, sources.map(({ path, bytes, modifiedAtMs }) => [path, bytes, modifiedAtMs])])
    : null;
  if (action === 'sync' && key === (shareRequest?.key ?? null)) return;

  const revision = Math.max(status.shareRevision, shareRequest?.revision ?? 0) + 1;
  const stopped = action === 'stop';
  const request = { key, revision, pending: true, stopped, error: null };
  useLanTransferStore.setState({ shareRequest: request });
  let error: string | null = null;
  try {
    if (key && address && !stopped) {
      await invoke('lan_transfer_share', { address, paths, revision });
    } else {
      await invoke('lan_transfer_stop_share', { revision, cancelDownloads: stopped });
    }
  } catch (failure) {
    error = String(failure);
  }
  if (useLanTransferStore.getState().shareRequest?.revision === revision) {
    useLanTransferStore.setState({ shareRequest: { ...request, pending: false, error } });
  }
}
