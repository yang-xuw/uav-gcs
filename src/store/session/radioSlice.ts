import type { StateCreator } from 'zustand';
import { sameConfigurationValue } from '../../models/parameterConfiguration';
import { type RadioDraft, type RadioSnapshot } from '../../models/radio';
import { parameterSourceKey, type ParameterBatchProgress } from '../../models/parameters';
import { editConfigurationDraft, settleConfigurationDraft, syncConfigurationDraft } from '../../services/parameters/configurationDraft';
import { radioValue, supportsThreePositions } from '../../services/radio/configuration';
import type { SessionState } from './types';

const equal = (draft: RadioDraft) => (id: number, a: Parameters<typeof sameConfigurationValue>[0], b: Parameters<typeof sameConfigurationValue>[1]) => sameConfigurationValue(a, b, draft.fields[id]?.float32);
const fields = (draft: RadioDraft) => new Map(Object.entries(draft.fields).map(([id, field]) => [Number(id), field]));
function initial(snapshot: RadioSnapshot, generation: number): RadioDraft {
  return { base: snapshot.values, edits: {}, fields: snapshot.fields, signature: snapshot.signature, generation, needsRestart: false,
    view: 'mapping', modeEditor: supportsThreePositions(radioValue(snapshot, snapshot.values, 'modeMap')) ? 'three' : 'six' };
}
function changeTarget(state: SessionState, sessionId: string, target: string, update: (draft: RadioDraft | undefined) => RadioDraft | undefined): Partial<SessionState> {
  if (!state.sessionsById[sessionId]) return {};
  const config = state.radioConfigurationBySession[sessionId] ?? { targets: {} }, previous = config.targets[target], next = update(previous);
  return !next || next === previous ? {} : { radioConfigurationBySession: { ...state.radioConfigurationBySession,
    [sessionId]: { targets: { ...config.targets, [target]: next } } } };
}
export function applyRadioBatch(state: SessionState['radioConfigurationBySession'], event: ParameterBatchProgress) {
  const target = parameterSourceKey(event), config = state[event.sessionId], draft = config?.targets[target];
  if (!draft || !event.items.some(item => draft.fields[item.parameterId]?.name === item.name)) return state;
  const next = settleConfigurationDraft(draft, event, fields(draft), equal(draft));
  return { ...state, [event.sessionId]: { targets: { ...config.targets, [target]: { ...next, lastBatch: event } } } };
}
type Actions = Pick<SessionState, 'syncRadioDraft' | 'editRadioDraft' | 'updateRadioView' | 'resetRadioDraft' | 'resolveRadioConflict'>;
export const createRadioSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  syncRadioDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return initial(snapshot, generation);
    if (draft.signature !== snapshot.signature && Object.keys(draft.edits).length) return draft;
    const batch = state.parameterBatchesBySession[sessionId]?.[target];
    const settled = settleConfigurationDraft(draft, batch, fields(draft), equal(draft), snapshot.values);
    const synced = syncConfigurationDraft(settled, snapshot.values, snapshot.signature, generation, equal(draft));
    return synced.signature === draft.signature ? synced : { ...synced, fields: snapshot.fields };
  })),
  editRadioDraft: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && editConfigurationDraft(draft, patch, equal(draft)))),
  updateRadioView: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, ...patch })),
  resetRadioDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => ({ ...initial(snapshot, generation),
    view: draft?.view ?? 'mapping', needsRestart: draft?.needsRestart ?? false, lastBatch: draft?.lastBatch }))),
  resolveRadioConflict: (sessionId, target, id, value, keepEdit) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits }; if (!keepEdit) delete edits[id];
    return { ...draft, base: { ...draft.base, [id]: value }, edits };
  })),
});
