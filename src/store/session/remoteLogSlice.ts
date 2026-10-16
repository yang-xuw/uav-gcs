import type { StateCreator } from 'zustand';
import { withoutKey } from './buffers';
import type { SessionState } from './types';

type Actions = Pick<SessionState,
  'applyRemoteLogCatalog'
  | 'applyRemoteLogDownloadProgress'
  | 'applyRemoteLogDeleteProgress'
  | 'clearRemoteLogState'
>;

export const createRemoteLogSlice: StateCreator<SessionState, [], [], Actions> = (set) => ({
  applyRemoteLogCatalog: ({ sessionId, peerId, entries }) =>
    set((s) => {
      if (!s.sessionsById[sessionId]) return s;
      const existing = s.remoteLogCatalogBySession[sessionId] ?? [];
      const otherPeers = existing.filter((entry) => entry.peerId !== peerId);
      const updated = entries.map((entry) => {
        const previous = existing.find((item) => item.logId === entry.logId && item.peerId === peerId);
        return { ...entry, sessionId, peerId, ...(previous?.localPath ? { localPath: previous.localPath } : {}) };
      });
      return { remoteLogCatalogBySession: { ...s.remoteLogCatalogBySession, [sessionId]: [...otherPeers, ...updated] } };
    }),
  applyRemoteLogDownloadProgress: (events) =>
    set((s) => {
      const next = { ...s.remoteLogDownloadsBySession };
      let nextCatalog = s.remoteLogCatalogBySession;
      for (const e of events) {
        if (!s.sessionsById[e.sessionId]) continue;
        const key = e.peerId ?? 'local';
        next[e.sessionId] = { ...withoutKey(next[e.sessionId] ?? {}, key), [key]: e };
        if (
          e.localPath
          && (e.state === 'complete' || e.state === 'partial' || e.state === 'cancelled')
        ) {
          const catalog = nextCatalog[e.sessionId] ?? [];
          const updatedCatalog = catalog.map((entry) =>
            entry.logId === e.logId && entry.peerId === e.peerId
              ? { ...entry, localPath: e.localPath }
              : entry,
          );
          if (updatedCatalog.some((entry, index) => entry !== catalog[index])) {
            if (nextCatalog === s.remoteLogCatalogBySession) {
              nextCatalog = { ...s.remoteLogCatalogBySession };
            }
            nextCatalog[e.sessionId] = updatedCatalog;
          }
        }
      }
      return {
        remoteLogCatalogBySession: nextCatalog,
        remoteLogDownloadsBySession: next,
      };
    }),
  applyRemoteLogDeleteProgress: (events) =>
    set((s) => {
      const nextDelete = { ...s.remoteLogDeletesBySession };
      let nextCatalog = s.remoteLogCatalogBySession;
      for (const event of events) {
        if (!s.sessionsById[event.sessionId]) continue;
        const key = event.peerId ?? 'local';
        nextDelete[event.sessionId] = { ...withoutKey(nextDelete[event.sessionId] ?? {}, key), [key]: event };
        const isTerminal =
          event.state === 'complete' || event.state === 'partial' || event.state === 'error';
        if (isTerminal && event.deletedLogIds.length > 0) {
          const deleted = new Set(event.deletedLogIds);
          const catalog = nextCatalog[event.sessionId] ?? [];
          const filtered = catalog.filter(
            (entry) => !(entry.peerId === event.peerId && deleted.has(entry.logId)),
          );
          if (filtered.length !== catalog.length) {
            if (nextCatalog === s.remoteLogCatalogBySession) {
              nextCatalog = { ...s.remoteLogCatalogBySession };
            }
            nextCatalog[event.sessionId] = filtered;
          }
        }
      }
      return {
        remoteLogCatalogBySession: nextCatalog,
        remoteLogDeletesBySession: nextDelete,
      };
    }),
  clearRemoteLogState: (sessionId) =>
    set((s) => ({
      remoteLogCatalogBySession: { ...s.remoteLogCatalogBySession, [sessionId]: [] },
      remoteLogDownloadsBySession: { ...s.remoteLogDownloadsBySession, [sessionId]: {} },
      remoteLogDeletesBySession: { ...s.remoteLogDeletesBySession, [sessionId]: {} },
    }))
});
