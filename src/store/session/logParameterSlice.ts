import type { StateCreator } from 'zustand';
import { withoutKey } from './buffers';
import type { SessionState } from './types';

type Actions = Pick<SessionState, 'applyLogParameterSnapshot' | 'selectLogParameterSnapshot'>;

export const createLogParameterSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  applyLogParameterSnapshot: chunk => set(state => {
    const id = chunk.sessionId;
    if (!state.sessionsById[id]) return state;
    const snapshots = state.logParameterSnapshotsBySession[id] ?? [];
    if (snapshots.some(snapshot => snapshot.snapshotId === chunk.snapshotId)) return state;
    const previous = state.pendingLogParameterSnapshotBySession[id];
    const matches = previous?.snapshotId === chunk.snapshotId && previous.timestampUs === chunk.timestampUs
      && previous.totalCount === chunk.totalCount && previous.parameters.length === chunk.offset;
    if (chunk.totalCount <= 0 || chunk.parameters.length === 0 || chunk.offset + chunk.parameters.length > chunk.totalCount
      || chunk.offset > 0 && !matches) {
      return { pendingLogParameterSnapshotBySession: withoutKey(state.pendingLogParameterSnapshotBySession, id),
        workspaceErrorsBySession: { ...state.workspaceErrorsBySession, [id]: 'Incomplete log parameter snapshot received.' } };
    }
    const parameters = chunk.offset === 0 ? chunk.parameters : [...previous.parameters, ...chunk.parameters];
    if (parameters.length < chunk.totalCount) {
      return { pendingLogParameterSnapshotBySession: { ...state.pendingLogParameterSnapshotBySession, [id]: { ...chunk, offset: 0, parameters } } };
    }
    const snapshot = { sessionId: id, snapshotId: chunk.snapshotId, timestampUs: chunk.timestampUs, parameters };
    return { pendingLogParameterSnapshotBySession: withoutKey(state.pendingLogParameterSnapshotBySession, id),
      logParameterSnapshotsBySession: { ...state.logParameterSnapshotsBySession, [id]: [...snapshots, snapshot] } };
  }),
  selectLogParameterSnapshot: (sessionId, snapshotId) => set(state =>
    state.logParameterSnapshotsBySession[sessionId]?.some(snapshot => snapshot.snapshotId === snapshotId)
      ? { selectedLogParameterSnapshotBySession: { ...state.selectedLogParameterSnapshotBySession, [sessionId]: snapshotId } }
      : state),
});
