export type TransferDirection = 'incoming' | 'outgoing';
export type TransferPhase = 'connecting' | 'pending' | 'running' | 'complete' | 'failed' | 'rejected' | 'cancelled' | 'expired';
export type TransferProgress = 'unreported' | 'transferring' | 'saving';

export interface LanTransfer {
  id: string;
  direction: TransferDirection;
  peer: string;
  address: string;
  startedAtMs: number;
  phase: TransferPhase;
  fileCount: number;
  filesDone: number;
  totalBytes: number;
  bytes: number;
  progress: TransferProgress;
  roots: string[];
  rootCount: number;
  currentFile: string | null;
  destination: string | null;
  /** Where each of `roots` was saved once an incoming transfer is complete; taken names get a number. */
  saved: string[];
  error: string | null;
  retry: boolean;
}

export interface LanSource {
  path: string;
  name: string;
  directory: boolean;
  bytes: number | null;
  createdAtMs: number | null;
  modifiedAtMs: number | null;
}

export interface LanBrowserDownload {
  id: number;
  name: string;
  address: string;
  startedAtMs: number;
  phase: 'sending' | 'sent' | 'interrupted' | 'cancelled' | 'failed';
  bytes: number;
  totalBytes: number | null;
  error: string | null;
}

export interface LanShare {
  revision: number;
  name: string;
  url: string;
  expiresAtMs: number;
  qrRows: string[];
}

export interface LanLastEntry {
  kind: 'message' | 'transfer';
  direction: TransferDirection;
  text: string;
  atMs: number;
}

/** Another UAV GCS computer: a saved conversation, a discovered device, or both. */
export interface LanContact {
  id: string;
  /** Alias when set, otherwise the name the device reports. */
  name: string;
  deviceName: string;
  alias: string | null;
  autoReceive: boolean;
  /** False for older versions, which can receive files but not messages. */
  chat: boolean;
  online: boolean;
  saved: boolean;
  addresses: string[];
  unread: number;
  last: LanLastEntry | null;
  revision: number;
  receiveDir: string | null;
  historyFile: string | null;
}

export type LanMessageDelivery = 'received' | 'sending' | 'delivered' | 'failed';

export type LanChatEntry = {
  kind: 'message';
  id: string;
  direction: TransferDirection;
  text: string;
  atMs: number;
  delivery: LanMessageDelivery;
  error: string | null;
} | {
  kind: 'transfer';
  id: string;
  direction: TransferDirection;
  atMs: number;
  roots: string[];
  rootCount: number;
  fileCount: number;
  totalBytes: number;
  /** Recorded end; null while active or when UAV GCS closed during the transfer. */
  phase: TransferPhase | null;
  bytes: number;
  filesDone: number;
  destination: string | null;
  saved: string[];
  error: string | null;
};

export interface LanTransferStatus {
  name: string;
  receiving: boolean;
  port: number | null;
  interfaces: Array<{ name: string; ip: string; }>;
  contacts: LanContact[];
  transfers: LanTransfer[];
  browserDownloads: LanBrowserDownload[];
  share: LanShare | null;
  shareRevision: number;
  listenerError: string | null;
  discoveryError: string | null;
  recordsDir: string | null;
  recordsError: string | null;
}

export function isPendingIncoming(transfer: LanTransfer): boolean {
  return transfer.direction === 'incoming' && transfer.phase === 'pending';
}

export function isActivePhase(phase: TransferPhase): boolean {
  return phase === 'connecting' || phase === 'pending' || phase === 'running';
}

export function lanAddress(status: LanTransferStatus | null, preferredIp: string | null): string | undefined {
  const interfaces = status?.interfaces;
  return interfaces?.find(item => item.ip === preferredIp)?.ip ?? interfaces?.[0]?.ip;
}

/** Conversations with history first, newest activity first, then nearby computers by name. */
export function sortContacts(contacts: LanContact[]): LanContact[] {
  return [...contacts].sort((left, right) => (right.last?.atMs ?? -1) - (left.last?.atMs ?? -1)
    || Number(right.online) - Number(left.online)
    || left.name.localeCompare(right.name));
}

export function lanUnreadCount(status: LanTransferStatus | null): number {
  return status?.contacts.reduce((total, contact) => total + contact.unread, 0) ?? 0;
}
