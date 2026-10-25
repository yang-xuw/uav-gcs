import type { StateCreator } from 'zustand';
import { ACTUATOR_FIELD_BY_ID, sameActuatorValue, type ActuatorDraft, type VehicleConfigurationState } from '../../models/mavlink/hammer/actuators';
import { parameterBatchActive, parameterSourceKey, type ParameterBatchProgress } from '../../models/parameters';
import type { SessionState } from './types';
import { editConfigurationDraft, settleConfigurationDraft, syncConfigurationDraft } from '../../services/mavlink/hammer/parameters/configurationDraft';
import { applyNamedConfigurationBatch } from '../../services/mavlink/hammer/parameters/configurationDraft';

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
    const settled = settleConfigurationDraft(draft, state.parameterBatchesBySession[sessionId]?.[target], ACTUATOR_FIELD_BY_ID, sameActuatorValue, values);
    return syncConfigurationDraft(settled, values, signature, generation, sameActuatorValue);
  })),
  editActuatorDraft: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && editConfigurationDraft(draft, patch, sameActuatorValue))),
  updateActuatorView: (sessionId, target, patch) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, ...patch })),
  resetActuatorDraft: (sessionId, target, values) => set(state => changeTarget(state, sessionId, target, draft => draft && { ...draft, base: values, edits: {} })),
  resolveActuatorConflict: (sessionId, target, id, deviceValue, keepEdit) => set(state => changeTarget(state, sessionId, target, draft => {
    if (!draft) return draft;
    const edits = { ...draft.edits }; if (!keepEdit) delete edits[id];
    return { ...draft, base: { ...draft.base, [id]: deviceValue }, edits };
  })),
  applyParameterBatches: events => set(state => {
    const batches = { ...state.parameterBatchesBySession }, configurations = { ...state.configurationBySession };
    let radioConfigurations = state.radioConfigurationBySession, tuningConfigurations = state.tuningConfigurationBySession;
    for (const event of events) {
      if (!state.sessionsById[event.sessionId]) continue;
      const target = parameterSourceKey(event), previous = batches[event.sessionId]?.[target];
      if (previous && previous.timestampMs > event.timestampMs) continue;
      batches[event.sessionId] = { ...batches[event.sessionId], [target]: event };
      radioConfigurations = applyNamedConfigurationBatch(radioConfigurations, event);
      tuningConfigurations = applyNamedConfigurationBatch(tuningConfigurations, event);
      if (parameterBatchActive(event)) continue;
      const config: VehicleConfigurationState | undefined = configurations[event.sessionId], draft = config?.targets[target];
      if (!draft) continue;
      const next = settleConfigurationDraft(draft, event, ACTUATOR_FIELD_BY_ID, sameActuatorValue);
      if (next !== draft) configurations[event.sessionId] = { ...config, targets: { ...config.targets, [target]: next } };
    }
    return { parameterBatchesBySession: batches, configurationBySession: configurations, radioConfigurationBySession: radioConfigurations, tuningConfigurationBySession: tuningConfigurations };
  }),
});
