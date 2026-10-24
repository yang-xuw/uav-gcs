import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MavlinkActuatorPanel from '@src/components/session/mavlink/MavlinkActuatorPanel';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import { ACTUATOR_FIELDS, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS } from '@src/models/actuators';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { useSessionStore } from '@src/store/useSessionStore';
import { actuatorParameters } from '../../../fixtures/actuators';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn(), cancel: vi.fn(), set: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, saveParameterBatch: bridge.save, cancelParameterBatch: bridge.cancel,
  setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: vi.fn() }));
vi.mock('@src/components/session/mavlink/actuators/ActuatorCanvas', () => ({ default: () => <div>Geometry preview</div> }));
const target = 'local:2/1';
let records = actuatorParameters();
function heartbeat(armed = false) {
  useSessionStore.getState().applyDecodedMessages([{ sessionId: 'actuators', messageName: 'HEARTBEAT', messageKey: 'HEARTBEAT/2/1', timestampMs: Date.now(),
    fields: [{ kind: 'string', key: 'autopilot', value: 'MAV_AUTOPILOT_GENERIC' }, { kind: 'number', key: 'base_mode', value: armed ? 128 : 0 }],
    meta: { systemId: 2, componentId: 1, messageId: 0, packetSequence: 1 } }]);
}
beforeEach(() => {
  vi.clearAllMocks(); records = actuatorParameters();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 'actuators', name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
  useSessionStore.getState().setSessionStatusLocally('actuators', 'connected'); heartbeat();
  bridge.save.mockResolvedValue(undefined); bridge.cancel.mockResolvedValue(undefined);
  bridge.refresh.mockImplementation(async () => {
    useSessionStore.getState().applyMavlinkParams(records);
    useSessionStore.getState().applyParameterActivity([{ sessionId: 'actuators', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }]);
  });
});
afterEach(() => vi.unstubAllGlobals());
async function open() {
  const result = render(<MavlinkActuatorPanel sessionId="actuators" />);
  await screen.findByLabelText('Selected actuator');
  await waitFor(() => expect((screen.getByLabelText('Read actuator configuration') as HTMLButtonElement).disabled).toBe(false));
  return result;
}
async function board() {
  fireEvent.click(screen.getByLabelText('Output settings'));
  fireEvent.change(screen.getByLabelText('Board profile'), { target: { value: 'h743-v1c' } });
  fireEvent.pointerDown(document.body);
}
function select(value: string) { fireEvent.change(screen.getByLabelText('Selected actuator'), { target: { value } }); }
function position(value: string) { fireEvent.change(screen.getByLabelText('Position X'), { target: { value } }); }
function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession.actuators[target];
  act(() => useSessionStore.getState().applyParameterBatches([{ ...current, timestampMs: Date.now(), ...patch }]));
}
it('loads compatible parameters automatically, requires an explicit board, and preserves decimal input', async () => {
  await open(); expect(bridge.refresh).toHaveBeenCalledOnce();
  const input = screen.getByLabelText('Position X');
  await userEvent.clear(input); await userEvent.type(input, '-0.125');
  expect((input as HTMLInputElement).value).toBe('-0.125');
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  await board();
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(false);
});
it('submits only edits with the complete baseline and retains save progress across independent pages', async () => {
  const panel = await open(); await board(); position('0.2');
  fireEvent.click(screen.getByText('Save changes'));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const [session, source, id, baseline, writes] = bridge.save.mock.calls[0];
  expect(session).toBe('actuators'); expect(source).toMatchObject({ systemId: 2, componentId: 1 }); expect(id).toBeTruthy();
  expect(baseline).toHaveLength(ACTUATOR_FIELDS.length); expect(writes).toEqual([{ parameterId: MOTOR_FIELDS.position.id, value: [.2, -.15, .04] }]);
  panel.rerender(<MavlinkParameterPanel sessionId="actuators" />);
  await screen.findByLabelText('Search parameters');
  expect((screen.getByText('Refresh') as HTMLButtonElement).disabled).toBe(true);
  expect(bridge.refresh).toHaveBeenCalledOnce();
  panel.rerender(<MavlinkActuatorPanel sessionId="actuators" />);
  await screen.findByText('Checking current values…');
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].edits[MOTOR_FIELDS.position.id]).toEqual([.2, -.15, .04]);
});
it('keeps storage failures retryable even when the new RAM value matches the draft', async () => {
  await open(); await board(); position('0.2'); select('servo:0');
  fireEvent.change(screen.getByLabelText('Trim'), { target: { value: '6' } });
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const current = useSessionStore.getState().parameterBatchesBySession.actuators[target];
  records = records.map(record => record.parameterId === MOTOR_FIELDS.position.id ? { ...record, value: [.2, -.15, .04] } : record.parameterId === SERVO_FIELDS.trim_deg.id ? { ...record, value: 6 } : record);
  act(() => useSessionStore.getState().applyMavlinkParams(records));
  progress({ state: 'failed', message: 'RAM updated; FRAM save failed', items: current.items.map(item => ({ ...item, state: item.parameterId === MOTOR_FIELDS.position.id ? 'saved' : 'storage-error' })) });
  await waitFor(() => expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(false));
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].edits).toEqual({ [SERVO_FIELDS.trim_deg.id]: 6 });
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledTimes(2));
  expect(bridge.save.mock.calls[1][2]).not.toBe(bridge.save.mock.calls[0][2]);
  expect(bridge.save.mock.calls[1][4]).toEqual([{ parameterId: SERVO_FIELDS.trim_deg.id, value: 6 }]);
  expect(bridge.save.mock.calls[1][3].find((item: { parameterId: number }) => item.parameterId === SERVO_FIELDS.trim_deg.id).value).toBe(6);
});
it('detects external edits and requires resolving the conflict before saving', async () => {
  await open(); await board(); position('0.2');
  const original = records.find(record => record.parameterId === MOTOR_FIELDS.position.id)!;
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...original, value: [.3, -.15, .04], timestampMs: Date.now() }]));
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Configuration changes')); fireEvent.click(screen.getByText('Keep my edit')); fireEvent.pointerDown(document.body);
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(false);
});
it('blocks saves for an armed vehicle and for conflicting timer assignments', async () => {
  await open(); await board(); position('0.2');
  act(() => heartbeat(true)); expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  act(() => heartbeat(false)); select('servo:0');
  fireEvent.change(screen.getByLabelText('Output port'), { target: { value: '2' } });
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText(/cannot share a timer/).length).toBeGreaterThan(0);
  expect(bridge.save).not.toHaveBeenCalled();
});
it('reorders paired tilt-chain entries and preserves drafts after leaving the page', async () => {
  const panel = await open(); await board();
  fireEvent.change(screen.getByLabelText('Tilt stage 1 ratio'), { target: { value: '.5' } });
  fireEvent.change(screen.getByLabelText('Tilt stage 1 axis X'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Tilt stage 1 axis Z'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Tilt stage 1 origin Z'), { target: { value: '.25' } });
  fireEvent.click(screen.getByLabelText('Move tilt stage 2 up'));
  const edits = useSessionStore.getState().configurationBySession.actuators.targets[target].edits;
  expect((edits[MOTOR_FIELDS.tilt_servos.id] as number[]).slice(0, 2)).toEqual([2, 1]);
  expect((edits[MOTOR_FIELDS.tilt_ratios.id] as number[]).slice(0, 2)).toEqual([1, .5]);
  expect((edits[MOTOR_FIELDS.tilt_axes.id] as number[]).slice(0, 6)).toEqual([0, 1, 0, 0, 0, 1]);
  expect((edits[MOTOR_FIELDS.tilt_origins.id] as number[]).slice(0, 6)).toEqual([.15, 0, .04, 0, 0, .25]);
  panel.unmount(); await open();
  expect((screen.getByLabelText('Tilt stage 1 servo') as HTMLSelectElement).value).toBe('2');
  expect((screen.getByLabelText('Tilt stage 2 ratio') as HTMLInputElement).value).toBe('0.5');
  expect((screen.getByLabelText('Tilt stage 2 axis Z') as HTMLInputElement).value).toBe('1');
  expect((screen.getByLabelText('Tilt stage 2 origin Z') as HTMLInputElement).value).toBe('0.25');
});
it('saves a complete 48-element geometry array and removes the former servo geometry editor', async () => {
  await open(); await board();
  fireEvent.change(screen.getByLabelText('Tilt stage 1 origin X'), { target: { value: '.25' } });
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const writes = bridge.save.mock.calls[0][4];
  expect(writes).toHaveLength(1); expect(writes[0].parameterId).toBe(0x0860);
  expect(writes[0].value).toHaveLength(48);
  expect(writes[0].value.slice(0, 6)).toEqual([.25, 0, 0, .15, 0, .04]);
  select('servo:0');
  expect(screen.queryByLabelText('Rotation axis X')).toBeNull();
  expect(screen.queryByText('Geometry', { selector: 'button' })).toBeNull();
  expect(screen.getByLabelText('Trim')).toBeTruthy();
});
it('allows zero rate and shows restart reminders only for saved output settings', async () => {
  await open(); await board(); select('servo:0');
  fireEvent.click(screen.getByLabelText('Unlimited rate'));
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].edits[SERVO_FIELDS.rate_limit_deg_s.id]).toBe(0);
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const current = useSessionStore.getState().parameterBatchesBySession.actuators[target];
  progress({ state: 'complete', items: current.items.map(item => ({ ...item, state: 'verified' })) });
  await screen.findByText('Output settings require restart');
});
it('does not invent a four-motor layout when the device has all outputs disabled', async () => {
  records = records.map(record => [COMMON_FIELDS.motorCount.id, COMMON_FIELDS.servoCount.id].includes(record.parameterId!) ? { ...record, value: 0 } : record);
  render(<MavlinkActuatorPanel sessionId="actuators" />);
  await screen.findByText(/No enabled outputs/);
  expect(screen.queryByLabelText('Selected actuator')).toBeNull();
});
it('keeps unsupported devices on the Actuator page instead of replacing it with Parameters', async () => {
  records = records.filter(record => record.parameterId !== MOTOR_FIELDS.position.id);
  render(<MavlinkActuatorPanel sessionId="actuators" />);
  await screen.findByText('This device does not expose compatible Flying Hammer actuator parameters.');
  expect(screen.queryByLabelText('Search parameters')).toBeNull();
  expect(screen.queryByLabelText('Configuration module')).toBeNull();
});
