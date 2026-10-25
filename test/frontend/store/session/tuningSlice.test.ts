import { beforeEach, expect, it } from 'vitest';
import { useSessionStore } from '@src/store/useSessionStore';
import { TUNING_FIELDS } from '@src/models/mavlink/hammer/tuning';
import { numericConfigurationSnapshot } from '@src/services/mavlink/hammer/parameters/numericConfiguration';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { tuningParameters } from '../../fixtures/tuning';

const sid = 'tuning', target = 'local:2/1';
const snapshot = () => numericConfigurationSnapshot(TUNING_FIELDS, tuningParameters(), 'schema');
const batch = (patch: Partial<ParameterBatchProgress>): ParameterBatchProgress => ({ sessionId: sid, systemId: 2, componentId: 1, batchId: 'save-1', state: 'writing', timestampMs: Date.now(), items: [], ...patch });
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  store.syncTuningDraft(sid, target, snapshot(), 0);
});
it('keeps dirty baselines across refreshes and blocks schema rebinding until discarded', () => {
  const store = useSessionStore.getState(), data = snapshot(), id = data.bindings.rateP.param!.parameterId!;
  store.editTuningDraft(sid, target, { [id]: [1.5, 2, 3] }); store.updateTuningView(sid, target, 'position');
  store.syncTuningDraft(sid, target, { ...data, values: { ...data.values, [id]: [2, 2, 3] } }, 1);
  let draft = useSessionStore.getState().tuningConfigurationBySession[sid].targets[target];
  expect(draft.base[id]).toEqual([1, 2, 3]); expect(draft.edits[id]).toEqual([1.5, 2, 3]); expect(draft.view).toBe('position');
  const fresh = numericConfigurationSnapshot(TUNING_FIELDS, tuningParameters().map(param => ({ ...param, parameterId: param.parameterId! + 100 })), 'new-schema');
  store.syncTuningDraft(sid, target, fresh, 1);
  expect(useSessionStore.getState().tuningConfigurationBySession[sid].targets[target].signature).toBe(data.signature);
  store.resetTuningDraft(sid, target, fresh, 1); draft = useSessionStore.getState().tuningConfigurationBySession[sid].targets[target];
  expect(draft.edits).toEqual({}); expect(draft.base[id]).toBeUndefined(); expect(draft.view).toBe('position');
});
it('settles acknowledged prefixes and records interrupted saves while the page is unmounted', () => {
  const store = useSessionStore.getState(), data = snapshot(), rate = data.bindings.rateP.param!, attitude = data.bindings.attitudeP.param!;
  store.editTuningDraft(sid, target, { [rate.parameterId!]: [1.5, 2, 3], [attitude.parameterId!]: [4, 4, 3] });
  store.applyParameterBatches([batch({ items: [{ parameterId: rate.parameterId!, name: rate.name, value: [1.5, 2, 3], state: 'saved' }, { parameterId: attitude.parameterId!, name: attitude.name, value: [4, 4, 3], state: 'writing' }] })]);
  store.applySessionStatus({ sessionId: sid, status: 'error', message: 'Disconnected' });
  const draft = useSessionStore.getState().tuningConfigurationBySession[sid].targets[target];
  expect(draft.edits).toEqual({ [attitude.parameterId!]: [4, 4, 3] }); expect(draft.lastBatch?.state).toBe('failed');
  expect(draft.lastBatch?.items[1].state).toBe('unconfirmed');
  store.removeSessionDef(sid); expect(useSessionStore.getState().tuningConfigurationBySession[sid]).toBeUndefined();
});
it('does not apply a save from another peer or another parameter that reused the same ID', () => {
  const store = useSessionStore.getState(), data = snapshot(), id = data.bindings.rateP.param!.parameterId!;
  store.editTuningDraft(sid, target, { [id]: [1.5, 2, 3] });
  store.applyParameterBatches([batch({ peerId: 'peer-b', state: 'complete', items: [{ parameterId: id, name: 'control.pid.rate_kp', value: [1.5, 2, 3], state: 'verified' }] })]);
  store.applyParameterBatches([batch({ state: 'complete', items: [{ parameterId: id, name: 'other.parameter', value: [1.5, 2, 3], state: 'verified' }] })]);
  expect(useSessionStore.getState().tuningConfigurationBySession[sid].targets[target].edits[id]).toEqual([1.5, 2, 3]);
});
