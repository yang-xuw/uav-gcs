import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HammerActuatorPanel from '@src/components/session/mavlink/hammer/HammerActuatorPanel';
import MavlinkParameterPanel from '@src/components/session/mavlink/MavlinkParameterPanel';
import { ACTUATOR_FIELDS, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS } from '@src/models/mavlink/hammer/actuators';
import type { ParameterBatchProgress } from '@src/models/parameters';
import { useSessionStore } from '@src/store/useSessionStore';
import { actuatorDefinitions, actuatorParameters } from '../../../../fixtures/actuators';

const bridge = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn(), cancel: vi.fn(), set: vi.fn(), send: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: bridge.refresh, saveParameterBatch: bridge.save, cancelParameterBatch: bridge.cancel,
  setMavlinkParam: bridge.set, cancelMavlinkParameterRefresh: vi.fn(), sendSessionProtocolCommand: bridge.send }));
vi.mock('@src/components/session/mavlink/hammer/actuators/ActuatorCanvas', () => ({ default: () => <div>Geometry preview</div> }));
const target = 'local:2/1';
let records = actuatorParameters();
let definitions = actuatorDefinitions();
function heartbeat(armed = false) {
  useSessionStore.getState().applyDecodedMessages([{ sessionId: 'actuators', messageName: 'HEARTBEAT', messageKey: 'HEARTBEAT/2/1', timestampMs: Date.now(),
    fields: [{ kind: 'string', key: 'autopilot', value: 'MAV_AUTOPILOT_GENERIC' }, { kind: 'number', key: 'base_mode', value: armed ? 128 : 0 }],
    meta: { systemId: 2, componentId: 1, messageId: 0, packetSequence: 1 } }]);
}
beforeEach(() => {
  vi.clearAllMocks(); records = actuatorParameters(); definitions = actuatorDefinitions();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: 'actuators', name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
  useSessionStore.getState().setSessionStatusLocally('actuators', 'connected'); heartbeat();
  useSessionStore.getState().applyParameterDefinitions([definitions]);
  bridge.save.mockResolvedValue(undefined); bridge.cancel.mockResolvedValue(undefined);
  bridge.send.mockResolvedValue(undefined);
  bridge.refresh.mockImplementation(async () => {
    useSessionStore.getState().applyMavlinkParams(records);
    useSessionStore.getState().applyParameterDefinitions([{ ...definitions, timestampMs: Date.now() }]);
    useSessionStore.getState().applyParameterActivity([{ sessionId: 'actuators', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }]);
  });
});
afterEach(() => vi.unstubAllGlobals());
async function open() {
  const result = render(<HammerActuatorPanel sessionId="actuators" />);
  await screen.findByLabelText('Selected actuator');
  await waitFor(() => expect((screen.getByLabelText('Read actuator configuration') as HTMLButtonElement).disabled).toBe(false));
  return result;
}
function select(value: string) { fireEvent.change(screen.getByLabelText('Selected actuator'), { target: { value } }); }
function position(value: string) { fireEvent.change(screen.getByLabelText('Position X'), { target: { value } }); }
function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession.actuators[target];
  act(() => useSessionStore.getState().applyParameterBatches([{ ...current, timestampMs: Date.now(), ...patch }]));
}
it('unifies motor and servo controls and previews without sending', async () => {
  await open();
  expect(screen.queryByLabelText('Local servo preview')).toBeNull();
  fireEvent.change(screen.getByLabelText('Motor 1 test output'), { target: { value: '25' } });
  fireEvent.change(screen.getByLabelText('Servo 1 test angle'), { target: { value: '30' } });
  expect((screen.getByLabelText('Motor 1 target') as HTMLInputElement).value).toBe('25');
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].preview[0]).toBe(30);
  expect(screen.getByLabelText('Servo 1 limited angle')).toBeTruthy();
  expect(bridge.send).not.toHaveBeenCalled();
});
it('shows calibrated endpoints separately from logical travel and sends the full shifted servo range', async () => {
  const calibration: Record<number, number> = {
    [SERVO_FIELDS.angle_min_deg.id]: -125, [SERVO_FIELDS.angle_max_deg.id]: 125,
    [SERVO_FIELDS.pulse_min_us.id]: 500, [SERVO_FIELDS.pulse_max_us.id]: 2500,
    [SERVO_FIELDS.trim_deg.id]: 90, [SERVO_FIELDS.rate_limit_deg_s.id]: 0,
  };
  records = records.map(record => record.parameterId! in calibration ? { ...record, value: calibration[record.parameterId!] } : record);
  await open(); select('servo:0');
  expect(screen.getByText('Calibration angle range')).toBeTruthy();
  expect((screen.getByLabelText('Minimum angle') as HTMLInputElement).value).toBe('-125');
  expect((screen.getByLabelText('Maximum angle') as HTMLInputElement).value).toBe('125');
  expect(screen.getByLabelText('Servo 1 logical travel').textContent).toBe('-215° to 35°');
  expect(screen.getByText('Logical 0° → 2220 μs')).toBeTruthy();
  const slider = screen.getByLabelText('Servo 1 test angle') as HTMLInputElement;
  expect([slider.min, slider.max]).toEqual(['-215', '35']);
  fireEvent.change(slider, { target: { value: '-215' } });
  await waitFor(() => expect(screen.getByLabelText('Servo 1 limited angle').textContent).toBe('-215.0°'));
  expect(within(screen.getByLabelText('Servo 1 test')).getByText('500 μs')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send to flight controller' }));
  await waitFor(() => expect(bridge.send).toHaveBeenCalled());
  expect(bridge.send.mock.calls[0][0].payload.servoAngle[0]).toBeCloseTo(-215 * Math.PI / 180);
  fireEvent.click(screen.getByRole('button', { name: 'Stop sending' }));
  fireEvent.change(screen.getByLabelText('Trim'), { target: { value: '-90' } });
  expect([slider.min, slider.max]).toEqual(['-35', '215']);
  expect((screen.getByLabelText('Servo 1 target angle') as HTMLInputElement).value).toBe('-35');
});
it('resets a servo to its nearest endpoint when trim moves logical zero outside travel', async () => {
  const calibration: Record<number, number> = {
    [SERVO_FIELDS.angle_min_deg.id]: -10, [SERVO_FIELDS.angle_max_deg.id]: 10,
    [SERVO_FIELDS.trim_deg.id]: 30, [SERVO_FIELDS.rate_limit_deg_s.id]: 0,
  };
  records = records.map(record => record.parameterId! in calibration ? { ...record, value: calibration[record.parameterId!] } : record);
  await open(); select('servo:0');
  expect(screen.getByLabelText('Servo 1 logical travel').textContent).toBe('-40° to -20°');
  expect(screen.getByText('Reset to -20° → 2000 μs')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Servo 1 test angle'), { target: { value: '-40' } });
  await waitFor(() => expect(screen.getByLabelText('Servo 1 limited angle').textContent).toBe('-40.0°'));
  fireEvent.click(screen.getByRole('button', { name: 'Reset actuator test values' }));
  expect((screen.getByLabelText('Servo 1 target angle') as HTMLInputElement).value).toBe('-20');
  await waitFor(() => expect(screen.getByLabelText('Servo 1 limited angle').textContent).toBe('-20.0°'));
  expect((screen.getByRole('button', { name: 'Send to flight controller' }) as HTMLButtonElement).disabled).toBe(false);
});
it('sends raw targets only after enabling and stops on disable or leaving the page', async () => {
  const panel = await open();
  fireEvent.change(screen.getByLabelText('Motor 1 test output'), { target: { value: '25' } });
  fireEvent.change(screen.getByLabelText('Servo 1 test angle'), { target: { value: '30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to flight controller' }));
  await waitFor(() => expect(bridge.send).toHaveBeenCalled());
  const start = bridge.send.mock.calls[0][0];
  expect(start.commandId).toBe('mavlink.actuator-test.start');
  expect(start.payload.motorValue[0]).toBe(.25);
  expect(start.payload.servoAngle[0]).toBeCloseTo(Math.PI / 6);
  fireEvent.click(screen.getByRole('button', { name: 'Stop sending' }));
  await waitFor(() => expect(bridge.send.mock.lastCall![0].commandId).toBe('mavlink.actuator-test.stop'));
  expect((screen.getByLabelText('Motor 1 target') as HTMLInputElement).value).toBe('25');
  fireEvent.click(screen.getByRole('button', { name: 'Send to flight controller' }));
  await waitFor(() => expect(bridge.send.mock.lastCall![0].commandId).toBe('mavlink.actuator-test.start'));
  panel.unmount();
  await waitFor(() => expect(bridge.send.mock.lastCall![0].commandId).toBe('mavlink.actuator-test.stop'));
});
it('stops sending when the vehicle arms without restarting when it disarms', async () => {
  await open(); fireEvent.click(screen.getByRole('button', { name: 'Send to flight controller' }));
  await waitFor(() => expect(bridge.send).toHaveBeenCalled());
  act(() => heartbeat(true));
  await waitFor(() => expect(bridge.send.mock.lastCall![0].commandId).toBe('mavlink.actuator-test.stop'));
  act(() => heartbeat(false));
  expect(screen.getByRole('button', { name: 'Send to flight controller' }).getAttribute('aria-pressed')).toBe('false');
});
it('loads device capabilities automatically and preserves decimal input without board selection', async () => {
  await open(); expect(bridge.refresh).toHaveBeenCalledOnce();
  const input = screen.getByLabelText('Position X');
  await userEvent.clear(input); await userEvent.type(input, '-0.125');
  expect((input as HTMLInputElement).value).toBe('-0.125');
  expect(screen.queryByLabelText('Board profile')).toBeNull();
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(false);
});
it('submits only edits with the complete baseline and retains save progress across independent pages', async () => {
  const panel = await open(); position('0.2');
  fireEvent.click(screen.getByText('Save changes'));
  await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const [session, source, id, baseline, writes] = bridge.save.mock.calls[0];
  expect(session).toBe('actuators'); expect(source).toMatchObject({ systemId: 2, componentId: 1 }); expect(id).toBeTruthy();
  expect(baseline).toHaveLength(ACTUATOR_FIELDS.length); expect(writes).toEqual([{ parameterId: MOTOR_FIELDS.position.id, value: [.2, -.15, .04] }]);
  panel.rerender(<MavlinkParameterPanel sessionId="actuators" />);
  await screen.findByLabelText('Search parameters');
  expect((screen.getByText('Refresh') as HTMLButtonElement).disabled).toBe(true);
  expect(bridge.refresh).toHaveBeenCalledOnce();
  panel.rerender(<HammerActuatorPanel sessionId="actuators" />);
  await screen.findByText('Checking current values…');
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].edits[MOTOR_FIELDS.position.id]).toEqual([.2, -.15, .04]);
});
it('keeps storage failures retryable even when the new RAM value matches the draft', async () => {
  await open(); position('0.2'); select('servo:0');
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
  await open(); position('0.2');
  const original = records.find(record => record.parameterId === MOTOR_FIELDS.position.id)!;
  act(() => useSessionStore.getState().applyMavlinkParams([{ ...original, value: [.3, -.15, .04], timestampMs: Date.now() }]));
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Configuration changes')); fireEvent.click(screen.getByText('Keep my edit')); fireEvent.pointerDown(document.body);
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(false);
});
it('blocks saves for an armed vehicle and for conflicting timer assignments', async () => {
  await open(); position('0.2');
  act(() => heartbeat(true)); expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  act(() => heartbeat(false)); select('servo:0');
  fireEvent.change(screen.getByLabelText('Output port'), { target: { value: '2' } });
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText(/cannot share this group/).length).toBeGreaterThan(0);
  expect(bridge.save).not.toHaveBeenCalled();
});
it('reorders paired tilt-chain entries and preserves drafts after leaving the page', async () => {
  const panel = await open();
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
  await open();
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
  await open(); select('servo:0');
  fireEvent.click(screen.getByLabelText('Unlimited rate'));
  expect(useSessionStore.getState().configurationBySession.actuators.targets[target].edits[SERVO_FIELDS.rate_limit_deg_s.id]).toBe(0);
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  const current = useSessionStore.getState().parameterBatchesBySession.actuators[target];
  progress({ state: 'complete', items: current.items.map(item => ({ ...item, state: 'verified' })) });
  await screen.findByText('Output settings require restart');
});
it('does not invent a four-motor layout when the device has all outputs disabled', async () => {
  records = records.map(record => [COMMON_FIELDS.motorCount.id, COMMON_FIELDS.servoCount.id].includes(record.parameterId!) ? { ...record, value: 0 } : record);
  render(<HammerActuatorPanel sessionId="actuators" />);
  await screen.findByText(/No enabled outputs/);
  expect(screen.queryByLabelText('Selected actuator')).toBeNull();
});
it('keeps unsupported devices on the Actuator page instead of replacing it with Parameters', async () => {
  records = records.filter(record => record.parameterId !== MOTOR_FIELDS.position.id);
  render(<HammerActuatorPanel sessionId="actuators" />);
  await screen.findByText('This device does not expose compatible Flying Hammer actuator parameters.');
  expect(screen.queryByLabelText('Search parameters')).toBeNull();
  expect(screen.queryByLabelText('Configuration module')).toBeNull();
});

it('uses enum labels from the device and saves UINT32 600 with the metadata hash', async () => {
  const parameter = records.find(param => param.parameterId === COMMON_FIELDS.dshot.id)!;
  parameter.value = 300;
  parameter.metadata!.values = [{ value: 300, label: 'Device low rate' }, { value: 600, label: 'Device high rate' }];
  await open(); fireEvent.click(screen.getByLabelText('Output settings'));
  expect(screen.queryByLabelText('Board profile')).toBeNull();
  const select = screen.getByLabelText('DShot rate') as HTMLSelectElement;
  expect([...select.options].map(option => option.textContent)).toEqual(['Device low rate', 'Device high rate']);
  fireEvent.change(select, { target: { value: '600' } }); fireEvent.pointerDown(document.body);
  fireEvent.click(screen.getByText('Save changes')); await waitFor(() => expect(bridge.save).toHaveBeenCalledOnce());
  expect(bridge.save.mock.calls[0][4]).toEqual([{ parameterId: 0x302, value: 600 }]);
  expect(bridge.save.mock.calls[0][5]).toBe(definitions.metadataHash);
});
it.each(['missing', 'unsupported', 'invalid'] as const)('preserves Parameters access when capabilities are %s', async state => {
  definitions.actuatorCapabilities = { state, value: null, message: 'Device output capabilities unavailable' };
  const panel = await open(); position('0.2');
  expect((screen.getByText('Save changes') as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText('Output port') as HTMLSelectElement).disabled).toBe(true);
  panel.rerender(<MavlinkParameterPanel sessionId="actuators" />);
  await screen.findByLabelText('Search parameters');
  await waitFor(() => expect((screen.getByText('Edit') as HTMLButtonElement).disabled).toBe(false));
});
it('offers only reported protocol-compatible ports and uses device names', async () => {
  definitions.actuatorCapabilities.value = { formatVersion: 1,
    ports: [{ id: 42, name: 'ESC feed', group: 17, protocols: ['dshot'] }, { id: 9, name: 'Tail servo', group: 17, protocols: ['pwm'] }, { id: 19, name: 'Future port', group: 17, protocols: ['future'] }],
    groups: [{ id: 17, sharedProtocol: false, sharedRate: false }], limits: { exclusivePorts: true, maxDshotChannels: 6 } };
  await open();
  const choices = () => [...(screen.getByLabelText('Output port') as HTMLSelectElement).options].filter(option => !option.disabled && option.value !== '0').map(option => option.textContent);
  expect(choices()).toEqual(['ESC feed']);
  select('servo:0'); expect(choices()).toEqual(['Tail servo']);
  fireEvent.click(screen.getByText('Outputs'));
  expect(screen.getByText('Group 17')).toBeTruthy();
  expect(screen.getByText('Future port')).toBeTruthy();
});
