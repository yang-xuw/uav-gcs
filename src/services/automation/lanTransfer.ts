import { invoke } from '@tauri-apps/api/core';
import type { LanChatEntry, LanSource, LanTransferStatus } from '../../models/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import {
  acceptLanTransfer, addLanContact, cancelLanTransfer, retryLanMessage, retryLanTransfer, sendLanFiles, sendLanMessage,
  setLanAlias, setLanAutoReceive, setLanReceiving, setLanSources, stopLanShare,
} from '../lanTransfer';
import { applicationTool, booleanArg, enumArg, pathProperty, stringArg } from './applicationArguments';
import { integerInput } from './deviceTarget';
import { waitForState } from './jobs';
import type { AutomationArguments, AutomationTool } from './types';

const contactProperty = { type: 'string', minLength: 1, maxLength: 256, description: 'A contact ID from lan_status.' };
const transferProperty = { type: 'string', minLength: 1, maxLength: 256 };
const pathsProperty = { type: 'array', minItems: 1, maxItems: 256, items: pathProperty };
const MAX_HISTORY_ENTRIES = 500;

function lanStatus(): Promise<LanTransferStatus> {
  return invoke<LanTransferStatus>('lan_transfer_status');
}

function contact(args: AutomationArguments) {
  return stringArg(args, 'contactId');
}

function paths(args: AutomationArguments): string[] {
  const value = args.paths;
  if (!Array.isArray(value) || value.some(path => typeof path !== 'string')) throw new Error('paths must be absolute file or folder paths.');
  return value;
}

/** Waits until the browser link reflects the request just made, then reports it. */
async function settledShare(signal: AbortSignal) {
  const request = await waitForState(useLanTransferStore, state => state.shareRequest?.pending === false ? state.shareRequest : undefined, signal, 15_000);
  if (request.error) throw new Error(request.error);
  const { share } = await lanStatus();
  return { sharing: share !== null && !request.stopped, url: share?.url ?? null, expiresAtMs: share?.expiresAtMs ?? null,
    paths: useLanTransferStore.getState().sources.map(source => source.path) };
}

export const lanTransferTools: AutomationTool[] = [
  applicationTool('lan_status', 'lan_transfer', 'read', 'Read this computer’s LAN Transfer identity, reception state and addresses, the other UAV GCS computers (contacts) and current transfers.',
    {}, [], async () => {
      const status = await lanStatus();
      return {
        name: status.name, receiving: status.receiving, port: status.port, interfaces: status.interfaces,
        listenerError: status.listenerError, discoveryError: status.discoveryError, recordsDir: status.recordsDir, recordsError: status.recordsError,
        contacts: status.contacts.map(({ id, name, deviceName, alias, online, chat, saved, autoReceive, unread, addresses, last, receiveDir }) =>
          ({ id, name, deviceName, alias, online, chat, saved, autoReceive, unread, addresses, last, receiveDir })),
        transfers: status.transfers,
        browserShare: status.share && { url: status.share.url, expiresAtMs: status.share.expiresAtMs, name: status.share.name },
        browserDownloads: status.browserDownloads,
      };
    }),

  applicationTool('lan_history', 'lan_transfer', 'read', 'Read a conversation with another computer in chronological order: messages with their delivery state and file transfers with their saved paths. offset skips the newest entries.',
    { contactId: contactProperty, offset: { type: 'integer', minimum: 0, default: 0 },
      limit: { type: 'integer', minimum: 1, maximum: MAX_HISTORY_ENTRIES, default: 50 } }, ['contactId'], async args => {
      const entries = await invoke<LanChatEntry[]>('lan_chat_history', { contact: contact(args) });
      const offset = integerInput(args.offset ?? 0, 'offset', 0);
      const limit = integerInput(args.limit ?? 50, 'limit', 1, MAX_HISTORY_ENTRIES);
      const end = Math.max(0, entries.length - offset);
      const start = Math.max(0, end - limit);
      return { total: entries.length, entries: entries.slice(start, end), olderOffset: start > 0 ? entries.length - start : null };
    }),

  applicationTool('lan_send_message', 'lan_transfer', 'additive', 'Send a text message to another computer. Delivery is confirmed in lan_history; failed messages can be retried with lan_retry_message.',
    { contactId: contactProperty, text: { type: 'string', minLength: 1, maxLength: 10_000 } }, ['contactId', 'text'], async args => {
      await sendLanMessage(contact(args), stringArg(args, 'text'));
      return { contactId: contact(args), queued: true };
    }),

  applicationTool('lan_retry_message', 'lan_transfer', 'additive', 'Send a failed message again with its original ID.',
    { contactId: contactProperty, messageId: transferProperty }, ['contactId', 'messageId'], async args => {
      await retryLanMessage(contact(args), stringArg(args, 'messageId'));
      return { contactId: contact(args), messageId: stringArg(args, 'messageId'), queued: true };
    }),

  applicationTool('lan_send_files', 'lan_transfer', 'additive', 'Send files and folders, by absolute path, to another computer as one transfer. The receiver accepts it unless it auto-receives from this computer; follow progress with lan_status.',
    { contactId: contactProperty, paths: pathsProperty }, ['contactId', 'paths'], async args => {
      const before = new Set((await lanStatus()).transfers.map(transfer => transfer.id));
      await sendLanFiles(contact(args), paths(args));
      const started = (await lanStatus()).transfers.filter(transfer => transfer.direction === 'outgoing' && !before.has(transfer.id));
      return { contactId: contact(args), transferIds: started.map(transfer => transfer.id) };
    }),

  applicationTool('lan_accept_transfer', 'lan_transfer', 'additive', 'Accept an incoming transfer that is waiting for approval. Omit destination to save into the contact’s received folder, or give an absolute folder.',
    { contactId: contactProperty, transferId: transferProperty, destination: pathProperty }, ['contactId', 'transferId'], async args => {
      const destination = args.destination === undefined ? null : stringArg(args, 'destination');
      await acceptLanTransfer(contact(args), stringArg(args, 'transferId'), destination);
      return { transferId: stringArg(args, 'transferId'), accepted: true };
    }),

  applicationTool('lan_cancel_transfer', 'lan_transfer', 'destructive-idempotent', 'Decline a pending incoming transfer or cancel a running one in either direction. Files already saved stay in place.',
    { transferId: transferProperty, direction: { enum: ['incoming', 'outgoing'] } }, ['transferId', 'direction'], async args => {
      await cancelLanTransfer(stringArg(args, 'transferId'), enumArg(args, 'direction', ['incoming', 'outgoing'] as const));
      return { transferId: stringArg(args, 'transferId'), cancelled: true };
    }),

  applicationTool('lan_retry_transfer', 'lan_transfer', 'additive', 'Retry a failed outgoing transfer with the same transfer ID.',
    { transferId: transferProperty }, ['transferId'], async args => {
      await retryLanTransfer(stringArg(args, 'transferId'));
      return { transferId: stringArg(args, 'transferId'), queued: true };
    }),

  applicationTool('lan_contact_add', 'lan_transfer', 'additive', 'Add a computer by IPv4 address and LAN Transfer port, for networks without mDNS discovery. Returns its contact ID.',
    { address: { type: 'string', minLength: 9, maxLength: 21, pattern: '^\\d{1,3}(\\.\\d{1,3}){3}:\\d{1,5}$', description: 'Such as 192.168.1.20:41234.' } },
    ['address'], async args => ({ contactId: await addLanContact(stringArg(args, 'address')) })),

  applicationTool('lan_contact_update', 'lan_transfer', 'idempotent', 'Rename a contact locally (an empty alias restores its device name), turn automatic reception of its transfers on or off, or mark its conversation read.',
    { contactId: contactProperty, alias: { type: 'string', maxLength: 120 }, autoReceive: { type: 'boolean' }, markRead: { const: true } },
    ['contactId'], async args => {
      const id = contact(args);
      if (args.alias !== undefined) await setLanAlias(id, stringArg(args, 'alias'));
      if (args.autoReceive !== undefined) await setLanAutoReceive(id, booleanArg(args, 'autoReceive'));
      if (args.markRead === true) await invoke('lan_chat_mark_read', { contact: id });
      return { contactId: id, updated: true };
    }),

  applicationTool('lan_set_receiving', 'lan_transfer', 'idempotent', 'Start or pause reception. A paused computer stops announcing itself and rejects new messages and transfers but can still send.',
    { enabled: { type: 'boolean' } }, ['enabled'], async args => {
      await setLanReceiving(booleanArg(args, 'enabled'));
      return { receiving: (await lanStatus()).receiving };
    }),

  applicationTool('lan_browser_share', 'lan_transfer', 'destructive-idempotent', 'Share files and folders through a browser download link for devices without UAV GCS, replacing the previous selection, or stop sharing. Links expire after 15 minutes; stopping cancels running downloads.',
    { paths: pathsProperty, stop: { const: true } }, [], async (args, context) => {
      if ((args.paths === undefined) === (args.stop === undefined)) throw new Error('Supply paths to share or stop: true.');
      // The share request reads the advertised address from the panel's status, which may not have loaded yet.
      if (!useLanTransferStore.getState().status) useLanTransferStore.setState({ status: await lanStatus() });
      if (args.stop === true) stopLanShare();
      else setLanSources(await invoke<LanSource[]>('lan_transfer_describe_paths', { paths: paths(args) }));
      return settledShare(context.signal);
    }),
];
