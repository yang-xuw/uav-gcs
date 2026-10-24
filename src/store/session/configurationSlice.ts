import type { StateCreator } from 'zustand';
import { ACTUATOR_FIELD_BY_ID, sameActuatorValue, type ActuatorDraft, type VehicleConfigurationState } from '../../models/actuators';
import { parameterBatchActive, parameterSourceKey, type ParameterBatchProgress } from '../../models/parameters';
import type { SessionState } from './types';

type Actions = Pick<SessionState, 'applyParameterBatches' | 'applyParameterDefinitions' | 'syncActuatorDraft' | 'editActuatorDraft'
  | 'updateActuatorView' | 'resetActuatorDraft' | 'resolveActuatorConflict'>;
function changeTarget(state: SessionState, sessionId: string, target: string, update: (draft: ActuatorDraft | undefined) => ActuatorDraft | undefined): Partial<SessionState> {
  if (!state.sessionsById[sessionId]) return {};
  const config = state.configurationBySession[sessionId] ?? { targets: {} };
  const current = config.targets[target], next = update(current);
  return !next || next === current ? {} : { configurationBySession: { ...state.configurationBySession, [sessionId]: { ...config, targets: { ...config.targets, [target]: next } } } };
}
export function interruptParameterBatch(batch: ParameterBatchProgress): ParameterBatchProgress {
  return parameterBatchActive(batch) ? { ...batch, state: 'failed', message: 'Connection closed. Read current values before continuing.',
    items: batch.items.map(item => item.state === 'writing' ? { ...item, state: 'unconfirmed' } : item) } : batch;
}
export const createConfigurationSlice: StateCreator<SessionState, [], [], Actions> = (set) => ({
  applyParameterDefinitions: events => set(state => {
    const definitions = { ...state.parameterDefinitionsBySession };
    for (const event of events) {
      if (!state.sessionsById[event.sessionId]) continue;
      const target = parameterSourceKey(event), previous = definitions[event.sessionId]?.[target];
      if (previous && previous.timestampMs > event.timestampMs) continue;
      definitions[event.sessionId] = { ...definitions[event.sessionId], [target]: event };
    }
    return { parameterDefinitionsBySession: definitions };
  }),
  syncActuatorDraft: (sessionId, target, values, signature, generation) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return { base: values, edits: {}, signature, generation, selected: null, view: 'layout', preview: {}, needsRestart: false };
    if (draft.signature !== signature && Object.keys(draft.edits).length) return draft;
    const base = { ...values }, edits = { ...draft.edits };
    let needsRestart = draft.needsRestart;
    const batch = state.parameterBatchesBySession[sessionId]?.[target];
    if (batch && !parameterBatchActive(batch)) for (const item of batch.items) {
      if (['saved', 'verified'].includes(item.state)) needsRestart ||= ACTUATOR_FIELD_BY_ID.get(item.parameterId)?.restart ?? false;
      if (['saved', 'verified'].includes(item.state) && sameActuatorValue(item.parameterId, item.value, edits[item.parameterId]) && sameActuatorValue(item.parameterId, item.value, values[item.parameterId])) delete edits[item.parameterId];
    }
    for (const id of Object.keys(edits).map(Number)) base[id] = draft.base[id];
    if (needsRestart === draft.needsRestart && Object.keys(edits).length === Object.keys(draft.edits).length && draft.generation === generation && draft.signature === signature && Object.keys(base).length === Object.keys(draft.base).length
      && Object.keys(base).every(id => sameActuatorValue(Number(id), base[Number(id)], draft.base[Number(id)]))) return draft;
    return { ...draft, base, edits, signature, generation, needsRestart };
  })),
  editActuatorDraft: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits };
    for (const [key, value] of Object.entries(patch)) {
      const id = Number(key);
      if (sameActuatorValue(id, value, draft.base[id])) delete edits[id]; else edits[id] = value;
    }
    return { ...draft, edits };
  })),
  updateActuatorView: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, ...patch })),
  resetActuatorDraft: (sessionId, target, values) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, base: values, edits: {} })),
  resolveActuatorConflict: (sessionId, target, id, deviceValue, keepEdit) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits }; if (!keepEdit) delete edits[id];
    return { ...draft, base: { ...draft.base, [id]: deviceValue }, edits };
  })),
  applyParameterBatches: events => set(state => {
    const batches = { ...state.parameterBatchesBySession }, configurations = { ...state.configurationBySession };
    for (const event of events) {
      if (!state.sessionsById[event.sessionId]) continue;
      const target = parameterSourceKey(event), previous = batches[event.sessionId]?.[target];
      if (previous && previous.timestampMs > event.timestampMs) continue;
      batches[event.sessionId] = { ...batches[event.sessionId], [target]: event };
      if (parameterBatchActive(event)) continue;
      const config: VehicleConfigurationState | undefined = configurations[event.sessionId], draft = config?.targets[target];
      if (!draft) continue;
      const edits = { ...draft.edits }, base = { ...draft.base }; let needsRestart = draft.needsRestart;
      for (const item of event.items) {
        if (!['saved', 'verified'].includes(item.state)) continue;
        base[item.parameterId] = item.value;
        if (sameActuatorValue(item.parameterId, edits[item.parameterId], item.value)) delete edits[item.parameterId];
        needsRestart ||= ACTUATOR_FIELD_BY_ID.get(item.parameterId)?.restart ?? false;
      }
      configurations[event.sessionId] = { ...config, targets: { ...config.targets, [target]: { ...draft, edits, base, needsRestart } } };
    }
    return { parameterBatchesBySession: batches, configurationBySession: configurations };
  }),
});
