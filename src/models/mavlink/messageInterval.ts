import { parameterSourceKey } from '../parameters';
import type { VehicleAddress } from './vehicle';

export interface MessageIntervalStatus extends VehicleAddress {
  sessionId: string;
  messageId: number;
  requestId: string;
  intervalUs: number;
  state: 'pending' | 'accepted' | 'rejected' | 'unconfirmed';
  message?: string | null;
  availableAfterMs?: number;
  timestampMs: number;
}

export interface MessageRateTarget extends VehicleAddress {
  sessionId: string;
  generation: number;
  messageId: number;
  messageName: string;
  messageKey: string;
  minIntervalUs: number;
  peerConnectedAtMs?: number;
}

export const messageIntervalKey = (target: VehicleAddress & { messageId: number }) => `${parameterSourceKey(target)}:${target.messageId}`;
export const messageIntervalPending = (status: MessageIntervalStatus | undefined) => status?.state === 'pending' || status?.state === 'unconfirmed';
