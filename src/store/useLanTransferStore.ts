import { create } from 'zustand';
import type { LanChatEntry, LanSource, LanTransferStatus } from '../models/lanTransfer';

interface ShareRequest {
  key: string | null;
  revision: number;
  pending: boolean;
  stopped: boolean;
  error: string | null;
}

export interface LanHistory {
  /** The contact revision these entries reflect. */
  revision: number;
  entries: LanChatEntry[];
  error: string | null;
}

interface LanTransferState {
  status: LanTransferStatus | null;
  error: string | null;
  /** Files offered through the browser download link. */
  sources: LanSource[];
  preferredIp: string | null;
  shareRequest: ShareRequest | null;
  activeContactId: string | null;
  /** True while the LAN panel is mounted, so new activity in the open conversation is not announced. */
  panelVisible: boolean;
  histories: Record<string, LanHistory>;
  drafts: Record<string, string>;
  /** Files and folders waiting in each conversation's composer until Send. */
  attachments: Record<string, LanSource[]>;
}

export const useLanTransferStore = create<LanTransferState>(() => ({
  status: null,
  error: null,
  sources: [],
  preferredIp: null,
  shareRequest: null,
  activeContactId: null,
  panelVisible: false,
  histories: {},
  drafts: {},
  attachments: {},
}));
