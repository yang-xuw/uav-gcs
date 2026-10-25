import { beforeEach, expect, it } from 'vitest';
import { useSessionStore } from '@src/store/useSessionStore';
import { radioSnapshot } from '@src/services/mavlink/hammer/radio/configuration';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { radioParameters } from '../../fixtures/radio';

const sid = 'radio', target = 'local:2/1';
const snapshot = () => radioSnapshot(radioParameters(), 'schema');
const batch = (patch: Partial<ParameterBatchProgress>): ParameterBatchProgress => ({ sessionId: sid, systemId: 2, componentId: 1, batchId: 'save-1', state: 'writing', timestampMs: Date.now(), items: [], ...patch });
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  useSessionStore.getState().syncRadioDraft(sid, target, snapshot(), 0);
});
it('preserves drafts and view state, and keeps a comparison baseline across refreshes and reconnects', () => {
  const store = useSessionStore.getState(), data = snapshot(), id = data.bindings.roll.param!.parameterId!;
  store.editRadioDraft(sid, target, { [id]: 9 }); store.updateRadioView(sid, target, { view: 'modes', modeEditor: 'six' });
  const fresh = { ...data, values: { ...data.values, [id]: 12 } };
  store.syncRadioDraft(sid, target, fresh, 1);
  expect(useSessionStore.getState().radioConfigurationBySession[sid].targets[target]).toMatchObject({ base: { [id]: 1 }, edits: { [id]: 9 }, view: 'modes', modeEditor: 'six', generation: 1 });
  store.resolveRadioConflict(sid, target, id, 12, true);
  expect(useSessionStore.getState().radioConfigurationBySession[sid].targets[target].base[id]).toBe(12);
});
it('retains failed persistence writes even when RAM matches, but clears acknowledged prefixes after disconnect', () => {
  const store = useSessionStore.getState(), data = snapshot(), port = data.bindings.port.param!, roll = data.bindings.roll.param!;
  store.editRadioDraft(sid, target, { [port.parameterId!]: 2, [roll.parameterId!]: 9 });
  store.applyParameterBatches([batch({ items: [
    { parameterId: port.parameterId!, name: port.name, value: 2, state: 'saved' },
    { parameterId: roll.parameterId!, name: roll.name, value: 9, state: 'writing' },
  ] })]);
  store.applySessionStatus({ sessionId: sid, status: 'error', message: 'Disconnected' });
  expect(useSessionStore.getState().radioConfigurationBySession[sid].targets[target].lastBatch?.state).toBe('failed');
  store.syncRadioDraft(sid, target, { ...data, values: { ...data.values, [port.parameterId!]: 2, [roll.parameterId!]: 9 } }, 1);
  let draft = useSessionStore.getState().radioConfigurationBySession[sid].targets[target];
  expect(draft.edits).toEqual({ [roll.parameterId!]: 9 }); expect(draft.needsRestart).toBe(true);
  store.applyParameterBatches([batch({ batchId: 'save-2', state: 'failed', items: [{ parameterId: roll.parameterId!, name: roll.name, value: 9, state: 'storage-error' }] })]);
  store.syncRadioDraft(sid, target, { ...data, values: { ...data.values, [roll.parameterId!]: 9 } }, 1);
  draft = useSessionStore.getState().radioConfigurationBySession[sid].targets[target];
  expect(draft.edits).toEqual({ [roll.parameterId!]: 9 }); expect(draft.lastBatch?.state).toBe('failed');
});
it('blocks rebinding dirty values when metadata or IDs change until edits are discarded', () => {
  const store = useSessionStore.getState(), data = snapshot(), id = data.bindings.roll.param!.parameterId!;
  store.editRadioDraft(sid, target, { [id]: 8 });
  const fresh = radioSnapshot(radioParameters().map(param => ({ ...param, parameterId: param.parameterId! + 100 })), 'new-schema');
  store.syncRadioDraft(sid, target, fresh, 1);
  expect(useSessionStore.getState().radioConfigurationBySession[sid].targets[target].signature).toBe(data.signature);
  store.resetRadioDraft(sid, target, fresh, 1);
  const draft = useSessionStore.getState().radioConfigurationBySession[sid].targets[target];
  expect(draft.signature).toBe(fresh.signature); expect(draft.edits).toEqual({}); expect(draft.base[id]).toBeUndefined();
});
it('isolates saves by both source and field identity and cleans state on session removal', () => {
  const store = useSessionStore.getState(), data = snapshot(), id = data.bindings.roll.param!.parameterId!;
  store.editRadioDraft(sid, target, { [id]: 8 });
  for (const patch of [{ peerId: 'peer-b', items: [{ parameterId: id, name: 'rc.roll', value: 8, state: 'verified' as const }] },
    { items: [{ parameterId: id, name: 'motor.count', value: 8, state: 'verified' as const }] }]) store.applyParameterBatches([batch({ state: 'complete', ...patch })]);
  expect(useSessionStore.getState().radioConfigurationBySession[sid].targets[target].edits[id]).toBe(8);
  store.removeSessionDef(sid);
  expect(useSessionStore.getState().radioConfigurationBySession[sid]).toBeUndefined();
});
