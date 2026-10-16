import type { StateCreator } from 'zustand';
import { normalizeBufferLimits } from '../../models/bufferLimits';
import { appendAppLog } from '../useAppLogStore';
import { withoutKey } from './buffers';
import { removeSessionData, sessionStatusPatch } from './lifecycleState';
import type { SessionState } from './types';

type Actions = Pick<SessionState,
  'setParserDescriptors'
  | 'addSession'
  | 'replaceSession'
  | 'removeSessionDef'
  | 'setActiveSession'
  | 'setSessionStatusLocally'
  | 'setSelectedPeer'
  | 'setSessionWorkspaceError'
  | 'applySessionStatus'
  | 'applySessionRepeatSend'
  | 'applySessionPeers'
>;

export const createRuntimeSlice: StateCreator<SessionState, [], [], Actions> = (set) => ({
  setParserDescriptors: (descriptors) => set({ parserDescriptors: descriptors }),
  addSession: (config) =>
    set((s) => ({
      sessionsById: { ...s.sessionsById, [config.id]: { ...config, limits: normalizeBufferLimits(config.limits) } },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),
  replaceSession: (config) =>
    set((s) => ({
      // Editing the connection does not replace the frontend's cache settings.
      sessionsById: {
        ...s.sessionsById, [config.id]: {
          ...config,
          limits: normalizeBufferLimits({ ...s.sessionsById[config.id]?.limits, ...config.limits }),
        }
      },
      sessionOrder: s.sessionOrder.includes(config.id)
        ? s.sessionOrder
        : [...s.sessionOrder, config.id],
    })),
  removeSessionDef: (sessionId) =>
    set((s) => {
      return {
        ...removeSessionData(s, sessionId),
        sessionOrder: s.sessionOrder.filter((id) => id !== sessionId),
        activeSessionId: s.activeSessionId === sessionId ? null : s.activeSessionId,
      };
    }),
  setActiveSession: (sessionId) => set({ activeSessionId: sessionId }),
  setSessionStatusLocally: (sessionId, status) =>
    set((s) => s.sessionsById[sessionId] ? ({
      sessionStatusById: { ...s.sessionStatusById, [sessionId]: status },
    }) : s),
  setSelectedPeer: (sessionId, peerId) =>
    set((s) => s.sessionsById[sessionId] ? ({
      selectedPeerBySession: {
        ...s.selectedPeerBySession,
        [sessionId]: peerId,
      },
    }) : s),
  setSessionWorkspaceError: (sessionId, msg) => {
    if (msg) {
      appendAppLog({
        level: 'error',
        scope: `session:${sessionId}`,
        message: msg,
      });
    }
    set((s) => s.sessionsById[sessionId] ? ({
      workspaceErrorsBySession: msg
        ? { ...s.workspaceErrorsBySession, [sessionId]: msg }
        : withoutKey(s.workspaceErrorsBySession, sessionId),
    }) : s);
  },
  applySessionStatus: (event) =>
    set((state) => {
      if (!state.sessionsById[event.sessionId]) return state;
      if (state.cacheErrorsBySession[event.sessionId] && ['connected', 'ready'].includes(event.status)) return state;
      if (event.status === 'error' && event.message) appendAppLog({
        level: 'error', scope: `session:${event.sessionId}`, message: event.message,
      });
      return sessionStatusPatch(state, event);
    }),
  applySessionRepeatSend: (event) =>
    set((s) => {
      if (!s.sessionsById[event.sessionId]) return s;
      const current = s.repeatSendBySession[event.sessionId];
      const isActive = event.status === 'started' || event.status === 'progress';

      if (isActive) {
        if (
          event.status === 'progress'
          && current
          && current.runId !== event.runId
        ) {
          return {};
        }
        return {
          repeatSendBySession: {
            ...s.repeatSendBySession,
            [event.sessionId]: event,
          },
        };
      }

      if (current && current.runId !== event.runId) return {};

      return {
        repeatSendBySession: withoutKey(s.repeatSendBySession, event.sessionId),
        workspaceErrorsBySession: event.status === 'error'
          ? {
            ...s.workspaceErrorsBySession,
            [event.sessionId]: event.message ?? 'Repeat send failed',
          }
          : s.workspaceErrorsBySession,
      };
    }),
  applySessionPeers: (sessionId, peers) =>
    set((s) => {
      if (!s.sessionsById[sessionId]) return s;
      const selectedPeerId = s.selectedPeerBySession[sessionId] ?? null;
      const keepSelection =
        !selectedPeerId || peers.some((peer) => peer.peerId === selectedPeerId);
      return {
        peersBySession: { ...s.peersBySession, [sessionId]: peers },
        selectedPeerBySession: keepSelection
          ? s.selectedPeerBySession
          : { ...s.selectedPeerBySession, [sessionId]: null },
      };
    })
});
