import type { ConfigurationField, ParameterConfigurationDraft, ParameterValueEquals, ParameterValues } from '../../models/parameterConfiguration';
import { parameterBatchActive, type ParameterBatchProgress } from '../../models/parameters';

export function settleConfigurationDraft<D extends ParameterConfigurationDraft>(draft: D, batch: ParameterBatchProgress | undefined,
  fields: ReadonlyMap<number, Pick<ConfigurationField, 'name' | 'restart'>>, equal: ParameterValueEquals, current?: ParameterValues): D {
  if (!batch || parameterBatchActive(batch)) return draft;
  const base = { ...draft.base }, edits = { ...draft.edits }; let needsRestart = draft.needsRestart, changed = false;
  for (const item of batch.items) {
    const field = fields.get(item.parameterId);
    if (field?.name !== item.name || !['saved', 'verified'].includes(item.state)
      || current && !equal(item.parameterId, item.value, current[item.parameterId])) continue;
    changed ||= !equal(item.parameterId, base[item.parameterId], item.value);
    base[item.parameterId] = item.value;
    if (Object.hasOwn(edits, item.parameterId) && equal(item.parameterId, edits[item.parameterId], item.value)) { delete edits[item.parameterId]; changed = true; }
    if (field.restart && !needsRestart) { needsRestart = true; changed = true; }
  }
  return changed ? { ...draft, base, edits, needsRestart } : draft;
}

export function syncConfigurationDraft<D extends ParameterConfigurationDraft>(draft: D, values: ParameterValues, signature: string,
  generation: number, equal: ParameterValueEquals): D {
  if (draft.signature !== signature && Object.keys(draft.edits).length) return draft;
  const base = { ...values };
  for (const id of Object.keys(draft.edits).map(Number)) base[id] = draft.base[id];
  if (draft.generation === generation && draft.signature === signature && Object.keys(base).length === Object.keys(draft.base).length
    && Object.keys(base).every(id => equal(Number(id), base[Number(id)], draft.base[Number(id)]))) return draft;
  return { ...draft, base, signature, generation };
}

export function editConfigurationDraft<D extends ParameterConfigurationDraft>(draft: D, patch: ParameterValues, equal: ParameterValueEquals): D {
  const edits = { ...draft.edits };
  for (const [key, value] of Object.entries(patch)) {
    const id = Number(key);
    if (equal(id, value, draft.base[id])) delete edits[id]; else edits[id] = value;
  }
  return { ...draft, edits };
}
