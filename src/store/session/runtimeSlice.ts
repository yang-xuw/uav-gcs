import type { StateCreator } from 'zustand';
import { normalizeBufferLimits } from '../../models/bufferLimits';
import { appendAppLog } from '../useAppLogStore';
import { withoutKey } from './buffers';
import { interruptParameterActivity, removeSessionData, sessionStatusPatch } from './lifecycleState';
import { interruptLogDownload, interruptLogDelete } from './remoteLogSlice';
import type { SessionState } from './types';
import { interruptParameterBatch } from './configurationSlice';
import { applyNamedConfigurationBatch } from '../../services/mavlink/hammer/parameters/configurationDraft';
import { interruptMessageIntervals } from './messageIntervalSlice';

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
        repeatSendResultBySession: { ...s.repeatSendResultBySession, [event.sessionId]: event },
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
      const connected = new Set(peers.filter(peer => peer.connected).map(peer => peer.peerId));
      const returning = new Set(peers.filter(peer => peer.connected
        && s.peersBySession[sessionId]?.some(previous => previous.peerId === peer.peerId && !previous.connected)).map(peer => peer.peerId));
      const disconnected = new Set([...(s.peersBySession[sessionId] ?? []), ...peers].filter(peer => !connected.has(peer.peerId)).map(peer => peer.peerId));
      const patch: Partial<SessionState> = {};
      if (disconnected.size || returning.size) {
        patch.remoteLogDownloadsBySession = { ...s.remoteLogDownloadsBySession, [sessionId]: Object.fromEntries(
          Object.entries(s.remoteLogDownloadsBySession[sessionId] ?? {}).filter(([peer]) => !returning.has(peer))
            .map(([peer, progress]) => [peer, disconnected.has(peer) ? interruptLogDownload(progress) : progress]),
        ) };
        patch.remoteLogDeletesBySession = { ...s.remoteLogDeletesBySession, [sessionId]: Object.fromEntries(
          Object.entries(s.remoteLogDeletesBySession[sessionId] ?? {}).filter(([peer]) => !returning.has(peer))
            .map(([peer, progress]) => [peer, disconnected.has(peer) ? interruptLogDelete(progress) : progress]),
        ) };
        patch.remoteLogCatalogBySession = { ...s.remoteLogCatalogBySession,
          [sessionId]: (s.remoteLogCatalogBySession[sessionId] ?? []).filter(entry => !entry.peerId || !returning.has(entry.peerId)) };
      }
      const intervals = s.messageIntervalsBySession[sessionId];
      if (intervals && (disconnected.size || returning.size)) {
        const remaining = Object.fromEntries(Object.entries(intervals).filter(([, value]) => !value.peerId || !returning.has(value.peerId)));
        patch.messageIntervalsBySession = { ...s.messageIntervalsBySession, [sessionId]: interruptMessageIntervals(remaining, disconnected) };
      }
      const batches = s.parameterBatchesBySession[sessionId] ?? {};
      const nextBatches = Object.fromEntries(Object.entries(batches).map(([key, batch]) => [key,
        batch.peerId && !connected.has(batch.peerId) ? interruptParameterBatch(batch) : batch,
      ]));
      if (Object.keys(batches).some(key => batches[key] !== nextBatches[key])) {
        patch.parameterBatchesBySession = { ...s.parameterBatchesBySession, [sessionId]: nextBatches };
        patch.radioConfigurationBySession = Object.values(nextBatches).reduce(applyNamedConfigurationBatch, s.radioConfigurationBySession);
        patch.tuningConfigurationBySession = Object.values(nextBatches).reduce(applyNamedConfigurationBatch, s.tuningConfigurationBySession);
      }
      const activity = s.parameterActivityBySession[sessionId] ?? {};
      const interrupted = Object.fromEntries(Object.entries(activity).filter(([, value]) => !value.peerId || !returning.has(value.peerId)).map(([key, value]) => {
        if (!value.peerId || connected.has(value.peerId)) return [key, value];
        disconnected.add(value.peerId);
        return [key, interruptParameterActivity(value)];
      }));
      if (Object.keys(activity).some(key => activity[key] !== interrupted[key])) {
        patch.parameterActivityBySession = { ...s.parameterActivityBySession, [sessionId]: interrupted };
      }
      const writes = s.pendingMavlinkParamWritesBySession[sessionId] ?? {};
      const remainingWrites = Object.fromEntries(Object.entries(writes).filter(([key]) => ![...disconnected].some(peer => key.startsWith(`${peer}:`))));
      if (Object.keys(writes).length !== Object.keys(remainingWrites).length) {
        patch.pendingMavlinkParamWritesBySession = { ...s.pendingMavlinkParamWritesBySession, [sessionId]: remainingWrites };
      }
      return {
        ...patch,
        peersBySession: { ...s.peersBySession, [sessionId]: peers },
        selectedPeerBySession: keepSelection
          ? s.selectedPeerBySession
          : { ...s.selectedPeerBySession, [sessionId]: null },
      };
    })
});
