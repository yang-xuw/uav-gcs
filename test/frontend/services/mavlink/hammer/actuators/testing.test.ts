import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { actuatorTestValues, startActuatorTest } from '@src/services/mavlink/hammer/actuators/testing';
import { actuatorConfiguration } from '@src/services/mavlink/hammer/actuators/configuration';
import { useSessionStore } from '@src/store/useSessionStore';
import type { ActuatorTestValues } from '@src/models/mavlink/hammer/actuatorTest';
import { actuatorValues } from '../../../../fixtures/actuators';

const bridge = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@src/services/SessionBridge', () => ({ sendSessionProtocolCommand: bridge.send }));
const target = { sessionId: 'actuators', generation: 0, systemId: 2, componentId: 1 };
const values = (): ActuatorTestValues => ({ motorValue: Array(16).fill(0), servoAngle: Array(16).fill(0), motorMask: 1, servoMask: 1 });
beforeEach(() => {
  vi.useFakeTimers(); bridge.send.mockReset(); bridge.send.mockResolvedValue(undefined);
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: target.sessionId, name: 'Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
  useSessionStore.getState().setSessionStatusLocally(target.sessionId, 'connected');
});
afterEach(() => vi.useRealTimers());

it('uses raw servo targets in radians and excludes unassigned outputs', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.motors[1].port = 0; config.servos[2].port = 0;
  config.servos[0].trim = 7; config.servos[0].reverse = true;
  const snapshot = actuatorTestValues(config, { 0: .25, 1: .8 }, { 0: 30, 1: -45, 2: 90 });
  expect(snapshot.motorMask).toBe(0b1101); expect(snapshot.servoMask).toBe(0b011);
  expect(snapshot.motorValue).toHaveLength(16); expect(snapshot.servoAngle).toHaveLength(16);
  expect(snapshot.motorValue.slice(0, 2)).toEqual([.25, 0]);
  expect(snapshot.servoAngle[0]).toBeCloseTo(Math.PI / 6);
  expect(snapshot.servoAngle[1]).toBeCloseTo(-Math.PI / 4); expect(snapshot.servoAngle[2]).toBe(0);
});

it('sends the full trim-shifted logical travel and clamps stale targets to the same range as the preview', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.servos[0] = { ...config.servos[0], min: -125, max: 125, trim: 90, reverse: true };
  expect(actuatorTestValues(config, {}, { 0: -215 }).servoAngle[0]).toBeCloseTo(-215 * Math.PI / 180);
  expect(actuatorTestValues(config, {}, { 0: 125 }).servoAngle[0]).toBeCloseTo(35 * Math.PI / 180);
  config.servos[0] = { ...config.servos[0], min: -10, max: 10, trim: 30 };
  expect(actuatorTestValues(config, {}, {}).servoAngle[0]).toBeCloseTo(-20 * Math.PI / 180);
});

it('refreshes only the latest values and stops before any further update', async () => {
  let current = values();
  const controller = startActuatorTest(target, () => current, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(bridge.send).toHaveBeenCalledOnce();
  expect(bridge.send.mock.calls[0][0]).toMatchObject({ sessionId: target.sessionId, generation: 0,
    commandId: 'mavlink.actuator-test.start', payload: { systemId: 2, componentId: 1 } });
  current = { ...values(), motorValue: [.3, ...Array(15).fill(0)] };
  await vi.advanceTimersByTimeAsync(100);
  expect(bridge.send.mock.lastCall![0].payload.motorValue[0]).toBe(.3);
  await controller.close();
  expect(bridge.send.mock.lastCall![0]).toMatchObject({ commandId: 'mavlink.actuator-test.stop', payload: { systemId: 2, componentId: 1 } });
  await vi.advanceTimersByTimeAsync(2000);
  expect(bridge.send).toHaveBeenCalledTimes(3);
});

it('orders a pending start, its stop and a new view without a backlog of updates', async () => {
  let resolve!: () => void;
  bridge.send.mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }));
  const old = startActuatorTest(target, values, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(bridge.send).toHaveBeenCalledOnce();
  const closing = old.close();
  const next = startActuatorTest(target, values, vi.fn());
  resolve(); await closing; await vi.advanceTimersByTimeAsync(0);
  expect(bridge.send.mock.calls.map(([request]) => request.commandId)).toEqual([
    'mavlink.actuator-test.start', 'mavlink.actuator-test.stop', 'mavlink.actuator-test.start',
  ]);
  await next.close();
});

it('reports a native rejection and never restarts automatically', async () => {
  const failed = vi.fn();
  bridge.send.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Flight controller rejected the actuator targets'));
  const controller = startActuatorTest(target, values, failed);
  await vi.advanceTimersByTimeAsync(500);
  expect(failed).toHaveBeenCalledWith(expect.stringContaining('rejected'));
  expect(bridge.send.mock.calls.map(([request]) => request.commandId)).toEqual([
    'mavlink.actuator-test.start', 'mavlink.actuator-test.update', 'mavlink.actuator-test.stop',
  ]);
  await controller.close();
});

it('does not send old updates or cleanup to a new connection generation', async () => {
  const failed = vi.fn();
  const controller = startActuatorTest(target, values, failed);
  await vi.advanceTimersByTimeAsync(0);
  useSessionStore.setState({ sessionGenerationById: { actuators: 1 } });
  await vi.advanceTimersByTimeAsync(100);
  await controller.close();
  expect(bridge.send).toHaveBeenCalledOnce(); expect(failed).toHaveBeenCalledOnce();
});
