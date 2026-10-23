import type { StateCreator } from 'zustand';
import { withoutKey } from './buffers';
import { mavlinkAutopilotVersionKey, mavlinkParamKey } from './mavlinkStats';
import { matchesPeerFilter } from './peerFilters';
import type { SessionState } from './types';
import type { ParameterValue } from '../../models/parameters';

export function mavlinkParamValuesClose(a: ParameterValue, b: ParameterValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => mavlinkParamValuesClose(value, b[index]));
  return a === b;
}

export function formatMavlinkParamValue(value: ParameterValue): string {
  if (Array.isArray(value)) return `[${value.map(formatMavlinkParamValue).join(', ')}]`;
  if (value === null) return '—';
  if (typeof value !== 'number') return String(value);
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return value.toString();
  return Number(value.toPrecision(8)).toString();
}

type Actions = Pick<SessionState,
  'trackMavlinkParameterWrite'
  | 'clearPendingMavlinkParameterWrites'
  | 'applyMavlinkAutopilotVersions'
  | 'applyMavlinkParams'
  | 'clearMavlinkParams'
  | 'applyParameterActivity'
>;

export const createParameterSlice: StateCreator<SessionState, [], [], Actions> = (set, get) => ({
  trackMavlinkParameterWrite: (sessionId, key, write) => {
    const latestParam = get().mavlinkParamsBySession[sessionId]?.[key];
    if (write.protocol !== 'hammer' && latestParam && latestParam.timestampMs > write.baselineTimestampMs) {
      if (!mavlinkParamValuesClose(latestParam.value, write.value)) {
        get().setSessionWorkspaceError(
          sessionId,
          `Parameter write was not accepted: ${write.name}: ${formatMavlinkParamValue(latestParam.value)}`,
        );
      }
      return;
    }

    set((s) => ({
      pendingMavlinkParamWritesBySession: {
        ...s.pendingMavlinkParamWritesBySession,
        [sessionId]: {
          ...(s.pendingMavlinkParamWritesBySession[sessionId] ?? {}),
          [key]: write,
        },
      },
    }));

    globalThis.setTimeout(() => {
      const current = get().pendingMavlinkParamWritesBySession[sessionId]?.[key];
      if (current?.requestId !== write.requestId) return;

      set((s) => {
        const sessionWrites = { ...(s.pendingMavlinkParamWritesBySession[sessionId] ?? {}) };
        delete sessionWrites[key];
        return {
          pendingMavlinkParamWritesBySession: Object.keys(sessionWrites).length > 0
            ? { ...s.pendingMavlinkParamWritesBySession, [sessionId]: sessionWrites }
            : withoutKey(s.pendingMavlinkParamWritesBySession, sessionId),
        };
      });
      get().setSessionWorkspaceError(sessionId, `Parameter write confirmation timed out: ${write.name}. Read the value before retrying.`);
    }, write.protocol === 'hammer' ? 10000 : 5000);
  },
  clearPendingMavlinkParameterWrites: (sessionId) =>
    set((s) => ({
      pendingMavlinkParamWritesBySession: withoutKey(
        s.pendingMavlinkParamWritesBySession,
        sessionId,
      ),
    })),
  applyMavlinkAutopilotVersions: (events) =>
    set((s) => {
      const next = { ...s.mavlinkAutopilotVersionsBySession };
      for (const version of events) {
        if (!s.sessionsById[version.sessionId]) continue;
        const sid = version.sessionId;
        const current = { ...(next[sid] ?? {}) };
        current[mavlinkAutopilotVersionKey(version)] = version;
        next[sid] = current;
      }
      return { mavlinkAutopilotVersionsBySession: next };
    }),
  applyMavlinkParams: (events) => {
    const rejectedBySession = new Map<string, string[]>();
    set((s) => {
      const next = { ...s.mavlinkParamsBySession };
      const changedSessions = new Set<string>();
      let nextPendingWrites = s.pendingMavlinkParamWritesBySession;
      let pendingWritesChanged = false;

      for (const param of events) {
        if (!s.sessionsById[param.sessionId]) continue;
        const sid = param.sessionId;
        const key = mavlinkParamKey(param);
        if (!changedSessions.has(sid)) { next[sid] = { ...(next[sid] ?? {}) }; changedSessions.add(sid); }
        next[sid][key] = param;

        const pending = nextPendingWrites[sid]?.[key];
        if (!pending || pending.protocol === 'hammer' || param.timestampMs <= pending.baselineTimestampMs) continue;

        if (!pendingWritesChanged) {
          nextPendingWrites = { ...nextPendingWrites };
          pendingWritesChanged = true;
        }
        const sessionWrites = { ...(nextPendingWrites[sid] ?? {}) };
        delete sessionWrites[key];
        if (Object.keys(sessionWrites).length > 0) {
          nextPendingWrites[sid] = sessionWrites;
        } else {
          delete nextPendingWrites[sid];
        }

        if (!mavlinkParamValuesClose(param.value, pending.value)) {
          const rejected = rejectedBySession.get(sid) ?? [];
          rejected.push(`${pending.name}: ${formatMavlinkParamValue(param.value)}`);
          rejectedBySession.set(sid, rejected);
        }
      }
      return {
        mavlinkParamsBySession: next,
        ...(pendingWritesChanged
          ? { pendingMavlinkParamWritesBySession: nextPendingWrites }
          : {}),
      };
    });

    for (const [sessionId, rejected] of rejectedBySession) {
      get().setSessionWorkspaceError(
        sessionId,
        `Parameter write was not accepted: ${rejected.join(', ')}`,
      );
    }
  },
  applyParameterActivity: events => {
    const errors = new Map<string, string>();
    set(state => {
      const activity = { ...state.parameterActivityBySession };
      const pending = { ...state.pendingMavlinkParamWritesBySession };
      for (const event of events) {
        if (!state.sessionsById[event.sessionId]) continue;
        const key = `${event.peerId ?? 'local'}:${event.systemId}/${event.componentId}`;
        const previous = activity[event.sessionId]?.[key];
        if (previous && previous.timestampMs > event.timestampMs) continue;
        activity[event.sessionId] = { ...activity[event.sessionId], [key]: event };
        if (event.requestId && event.state !== 'writing') {
          const writes = { ...pending[event.sessionId] };
          const prefix = `${event.peerId ?? 'local'}:${event.systemId}/${event.componentId}:`;
          for (const [key, write] of Object.entries(writes)) {
            if (write.requestId === event.requestId && key.startsWith(prefix)
              && (event.protocol !== 'hammer' || key === `${prefix}hammer/${event.parameterId}`)) delete writes[key];
          }
          if (Object.keys(writes).length) pending[event.sessionId] = writes; else delete pending[event.sessionId];
        }
        if (['error', 'unconfirmed', 'storage-error'].includes(event.state) && event.message) errors.set(event.sessionId, event.message);
      }
      return { parameterActivityBySession: activity, pendingMavlinkParamWritesBySession: pending };
    });
    for (const [session, message] of errors) get().setSessionWorkspaceError(session, message);
  },
  clearMavlinkParams: (sessionId, peerId = null, target) =>
    set((s) => {
      const current = s.mavlinkParamsBySession[sessionId] ?? {};
      const nextParams = Object.fromEntries(Object.entries(current).filter(([, param]) =>
        !((!peerId || matchesPeerFilter(param.peerId, peerId)) && (!target || param.systemId === target.systemId && param.componentId === target.componentId))));
      return {
        mavlinkParamsBySession: { ...s.mavlinkParamsBySession, [sessionId]: nextParams },
      };
    })
});
