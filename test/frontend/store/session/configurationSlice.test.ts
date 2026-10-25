import { beforeEach, expect, it } from 'vitest';
import { MOTOR_FIELDS, SERVO_FIELDS } from '@src/models/mavlink/hammer/actuators';
import { useSessionStore } from '@src/store/useSessionStore';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { actuatorDefinitions, actuatorValues } from '../../fixtures/actuators';

const sid = 'actuators', target = 'local:2/1';
const batch = (patch: Partial<ParameterBatchProgress>): ParameterBatchProgress => ({ sessionId: sid, systemId: 2, componentId: 1, batchId: 'save-1', state: 'writing', timestampMs: 100, items: [], ...patch });
beforeEach(() => {
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
  useSessionStore.getState().syncActuatorDraft(sid, target, actuatorValues(), 'schema', 0);
});
it('refreshes unedited values and preserves the comparison baseline for edited fields', () => {
  const store = useSessionStore.getState(), position = MOTOR_FIELDS.position.id;
  store.editActuatorDraft(sid, target, { [position]: [.2, 0, 0] });
  const fresh = { ...actuatorValues(), [position]: [.3, 0, 0], [SERVO_FIELDS.trim_deg.id]: 5 };
  store.syncActuatorDraft(sid, target, fresh, 'schema', 1);
  const draft = useSessionStore.getState().configurationBySession[sid].targets[target];
  expect(draft.base[position]).toEqual([.15, -.15, .04]); expect(draft.edits[position]).toEqual([.2, 0, 0]);
  expect(draft.base[SERVO_FIELDS.trim_deg.id]).toBe(5); expect(draft.generation).toBe(1);
});
it('retains unconfirmed writes across reconnection while clearing acknowledged prefix entries', () => {
  const store = useSessionStore.getState(), trim = SERVO_FIELDS.trim_deg.id, position = MOTOR_FIELDS.position.id;
  store.editActuatorDraft(sid, target, { [trim]: 6, [position]: [.2, 0, 0] });
  store.applyParameterBatches([batch({ items: [
    { parameterId: trim, name: 'servo.output[0].trim_deg', value: 6, state: 'saved' },
    { parameterId: position, name: 'motor.output[0].position', value: [.2, 0, 0], state: 'writing' },
  ] })]);
  store.applySessionStatus({ sessionId: sid, status: 'error', message: 'Disconnected' });
  expect(useSessionStore.getState().parameterBatchesBySession[sid][target].items[1].state).toBe('unconfirmed');
  store.syncActuatorDraft(sid, target, { ...actuatorValues(), [trim]: 6, [position]: [.2, 0, 0] }, 'schema', 1);
  const draft = useSessionStore.getState().configurationBySession[sid].targets[target];
  expect(draft.edits[trim]).toBeUndefined(); expect(draft.edits[position]).toEqual([.2, 0, 0]); expect(draft.needsRestart).toBe(true);
});
it('cleans configuration and batch state when a session is removed', () => {
  useSessionStore.getState().applyParameterDefinitions([actuatorDefinitions()]);
  useSessionStore.getState().applyParameterBatches([batch({})]);
  useSessionStore.getState().removeSessionDef(sid);
  expect(useSessionStore.getState().configurationBySession[sid]).toBeUndefined();
  expect(useSessionStore.getState().parameterBatchesBySession[sid]).toBeUndefined();
  expect(useSessionStore.getState().parameterDefinitionsBySession[sid]).toBeUndefined();
});
it('scopes capabilities by device and peer and drops them on a new connection', () => {
  const first = actuatorDefinitions(), second = { ...actuatorDefinitions(), peerId: 'peer-b', metadataHash: 'another-hash' };
  useSessionStore.getState().applyParameterDefinitions([first, second]);
  expect(useSessionStore.getState().parameterDefinitionsBySession[sid]['local:2/1'].metadataHash).toBe(first.metadataHash);
  expect(useSessionStore.getState().parameterDefinitionsBySession[sid]['peer-b:2/1'].metadataHash).toBe(second.metadataHash);
  useSessionStore.getState().applySessionStatus({ sessionId: sid, status: 'connecting' });
  expect(useSessionStore.getState().parameterDefinitionsBySession[sid]).toEqual({});
});
