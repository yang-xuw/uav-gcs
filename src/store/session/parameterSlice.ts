import type { StateCreator } from 'zustand';
import { withoutKey } from './buffers';
import { mavlinkAutopilotVersionKey, mavlinkParamKey } from './mavlinkStats';
import { matchesPeerFilter } from './peerFilters';
import type { SessionState } from './types';

export function mavlinkParamValuesClose(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
}

export function formatMavlinkParamValue(value: number): string {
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
>;

export const createParameterSlice: StateCreator<SessionState, [], [], Actions> = (set, get) => ({
  trackMavlinkParameterWrite: (sessionId, key, write) => {
    const latestParam = get().mavlinkParamsBySession[sessionId]?.[key];
    if (latestParam && latestParam.timestampMs > write.baselineTimestampMs) {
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
      get().setSessionWorkspaceError(sessionId, `Parameter write timed out: ${write.name}`);
    }, 5000);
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
      let nextPendingWrites = s.pendingMavlinkParamWritesBySession;
      let pendingWritesChanged = false;

      for (const param of events) {
        if (!s.sessionsById[param.sessionId]) continue;
        const sid = param.sessionId;
        const key = mavlinkParamKey(param);
        const current = { ...(next[sid] ?? {}) };
        current[key] = param;
        next[sid] = current;

        const pending = nextPendingWrites[sid]?.[key];
        if (!pending || param.timestampMs <= pending.baselineTimestampMs) continue;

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
  clearMavlinkParams: (sessionId, peerId = null) =>
    set((s) => {
      const current = s.mavlinkParamsBySession[sessionId] ?? {};
      const nextParams = peerId
        ? Object.fromEntries(
          Object.entries(current).filter(([, param]) =>
            !matchesPeerFilter(param.peerId, peerId),
          ),
        )
        : {};
      return {
        mavlinkParamsBySession: { ...s.mavlinkParamsBySession, [sessionId]: nextParams },
      };
    })
});
