import type { StateCreator } from 'zustand';
import { type RadioDraft, type RadioSnapshot } from '../../models/mavlink/hammer/radio';
import { editConfigurationDraft, namedConfigurationEqual, namedConfigurationFields, settleConfigurationDraft, syncConfigurationDraft } from '../../services/mavlink/hammer/parameters/configurationDraft';
import { supportsThreePositions } from '../../services/mavlink/hammer/radio/configuration';
import { configurationValue } from '../../services/mavlink/hammer/parameters/numericConfiguration';
import type { SessionState } from './types';

function initial(snapshot: RadioSnapshot, generation: number): RadioDraft {
  return { base: snapshot.values, edits: {}, fields: snapshot.fields, signature: snapshot.signature, generation, needsRestart: false,
    view: 'mapping', modeEditor: supportsThreePositions(configurationValue(snapshot, snapshot.values, 'modeMap')) ? 'three' : 'six' };
}
function changeTarget(state: SessionState, sessionId: string, target: string, update: (draft: RadioDraft | undefined) => RadioDraft | undefined): Partial<SessionState> {
  if (!state.sessionsById[sessionId]) return {};
  const config = state.radioConfigurationBySession[sessionId] ?? { targets: {} }, previous = config.targets[target], next = update(previous);
  return !next || next === previous ? {} : { radioConfigurationBySession: { ...state.radioConfigurationBySession,
    [sessionId]: { targets: { ...config.targets, [target]: next } } } };
}
type Actions = Pick<SessionState, 'syncRadioDraft' | 'editRadioDraft' | 'updateRadioView' | 'resetRadioDraft' | 'resolveRadioConflict'>;
export const createRadioSlice: StateCreator<SessionState, [], [], Actions> = set => ({
  syncRadioDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return initial(snapshot, generation);
    if (draft.signature !== snapshot.signature && Object.keys(draft.edits).length) return draft;
    const batch = state.parameterBatchesBySession[sessionId]?.[target];
    const settled = settleConfigurationDraft(draft, batch, namedConfigurationFields(draft), namedConfigurationEqual(draft), snapshot.values);
    const synced = syncConfigurationDraft(settled, snapshot.values, snapshot.signature, generation, namedConfigurationEqual(draft));
    return synced.signature === draft.signature ? synced : { ...synced, fields: snapshot.fields };
  })),
  editRadioDraft: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && editConfigurationDraft(draft, patch, namedConfigurationEqual(draft)))),
  updateRadioView: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, ...patch })),
  resetRadioDraft: (sessionId, target, snapshot, generation) => set(state => changeTarget(state, sessionId, target, draft => ({ ...initial(snapshot, generation),
    view: draft?.view ?? 'mapping', needsRestart: draft?.needsRestart ?? false, lastBatch: draft?.lastBatch }))),
  resolveRadioConflict: (sessionId, target, id, value, keepEdit) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits }; if (!keepEdit) delete edits[id];
    return { ...draft, base: { ...draft.base, [id]: value }, edits };
  })),
});
