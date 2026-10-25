import type { StateCreator } from 'zustand';
import { messageIntervalKey, type MessageIntervalStatus } from '../../models/mavlink/messageInterval';
import type { SessionState } from './types';

export function interruptMessageIntervals(current: Record<string, MessageIntervalStatus> | undefined, peerIds?: Set<string>) {
  return Object.fromEntries(Object.entries(current ?? {}).map(([key, status]) => [key,
    status.state === 'pending' && (!peerIds || status.peerId && peerIds.has(status.peerId))
      ? { ...status, state: 'unconfirmed' as const, message: 'Connection closed before the rate change was confirmed.' }
      : status,
  ]));
}

type Actions = Pick<SessionState, 'beginMessageIntervalRequest' | 'applyMessageIntervals'>;
export const createMessageIntervalSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  beginMessageIntervalRequest: event => set(state => !state.sessionsById[event.sessionId] ? {} : ({
    messageIntervalsBySession: { ...state.messageIntervalsBySession,
      [event.sessionId]: { ...state.messageIntervalsBySession[event.sessionId], [messageIntervalKey(event)]: event } },
  })),
  applyMessageIntervals: events => set(state => {
    const sessions = { ...state.messageIntervalsBySession };
    for (const event of events) {
      if (!state.sessionsById[event.sessionId]) continue;
      const key = messageIntervalKey(event);
      const previous = sessions[event.sessionId]?.[key];
      if (previous && previous.requestId !== event.requestId) continue;
      if (previous?.requestId === event.requestId && previous.state !== 'pending' && event.state === 'pending') continue;
      sessions[event.sessionId] = { ...sessions[event.sessionId], [key]: event };
    }
    return { messageIntervalsBySession: sessions };
  }),
});
