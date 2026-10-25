import type { StateCreator } from 'zustand';
import type { TuningDraft, TuningSnapshot } from '../../models/mavlink/hammer/tuning';
import { DEFAULT_TUNING_RESPONSES } from '../../models/mavlink/hammer/tuningTelemetry';
import { editConfigurationDraft, namedConfigurationEqual, namedConfigurationFields, settleConfigurationDraft, syncConfigurationDraft } from '../../services/mavlink/hammer/parameters/configurationDraft';
import type { SessionState } from './types';

function initial(snapshot: TuningSnapshot, generation: number): TuningDraft {
  return { base: snapshot.values, edits: {}, fields: snapshot.fields, signature: snapshot.signature, generation, needsRestart: false, view: 'attitude' };
}
function emptyView(generation: number): TuningDraft {
  return { base: {}, edits: {}, fields: {}, signature: '', generation, needsRestart: false, view: 'attitude' };
}
function changeTarget(state: SessionState, sessionId: string, target: string, update: (draft: TuningDraft | undefined) => TuningDraft | undefined): Partial<SessionState> {
  if (!state.sessionsById[sessionId]) return {};
  const config = state.tuningConfigurationBySession[sessionId] ?? { targets: {} }, previous = config.targets[target], next = update(previous);
  return !next || next === previous ? {} : { tuningConfigurationBySession: { ...state.tuningConfigurationBySession,
    [sessionId]: { targets: { ...config.targets, [target]: next } } } };
}
type Actions = Pick<SessionState, 'syncTuningDraft' | 'editTuningDraft' | 'updateTuningView' | 'updateTuningResponses' | 'resetTuningDraft' | 'resolveTuningConflict'>;
export const createTuningSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  syncTuningDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return initial(snapshot, generation);
    if (draft.signature !== snapshot.signature && Object.keys(draft.edits).length) return draft;
    const settled = settleConfigurationDraft(draft, state.parameterBatchesBySession[sessionId]?.[target], namedConfigurationFields(draft), namedConfigurationEqual(draft), snapshot.values);
    const synced = syncConfigurationDraft(settled, snapshot.values, snapshot.signature, generation, namedConfigurationEqual(draft));
    return synced.signature === draft.signature ? synced : { ...synced, fields: snapshot.fields };
  })),
  editTuningDraft: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && editConfigurationDraft(draft, patch, namedConfigurationEqual(draft)))),
  updateTuningView: (sessionId, target, view) => set(state => changeTarget(state, sessionId, target, draft => ({ ...(draft ?? emptyView(state.sessionGenerationById[sessionId] ?? 0)), view }))),
  updateTuningResponses: (sessionId, target, update) => set(state => changeTarget(state, sessionId, target, draft => ({ ...(draft ?? emptyView(state.sessionGenerationById[sessionId] ?? 0)), responses: update(draft?.responses ?? DEFAULT_TUNING_RESPONSES) }))),
  resetTuningDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => ({ ...initial(snapshot, generation), view: draft?.view ?? 'attitude', lastBatch: draft?.lastBatch, responses: draft?.responses }))),
  resolveTuningConflict: (sessionId, target, id, value, keepEdit) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits }; if (!keepEdit) delete edits[id];
    return { ...draft, base: { ...draft.base, [id]: value }, edits };
  })),
});
