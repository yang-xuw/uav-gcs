import { expect, it } from 'vitest';
import { actuatorConfiguration } from '@src/services/mavlink/hammer/actuators/configuration';
import { resolveActuatorLayout, servoResponse } from '@src/services/mavlink/hammer/actuators/kinematics';
import { actuatorValues } from '../../../../fixtures/actuators';

const close = (a: number[], b: number[]) => a.forEach((value, index) => expect(value).toBeCloseTo(b[index], 9));
it('rotates position around the specified pivot, while direction is only rotated', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.motors = [{ ...config.motors[0], position: [2, 0, 0], direction: [1, 0, 0],
    joints: [{ servo: 1, ratio: 1, axis: [0, 0, 1], origin: [1, 0, 0] }] }];
  const result = resolveActuatorLayout(config, { 0: 90 }).motors[0];
  close(result.position, [1, 1, 0]); close(result.direction, [0, 1, 0]);
});
it('composes from body to motor in list order, without sorting servo IDs or fixing child axes to the body', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.motors = [{ ...config.motors[0], position: [1, 0, 0], direction: [0, 0, 1], joints: [
    { servo: 2, ratio: 1, axis: [0, 0, 1], origin: [0, 0, 0] },
    { servo: 1, ratio: 1, axis: [0, 1, 0], origin: [0, 0, 0] },
  ] }];
  const layout = resolveActuatorLayout(config, { 0: 90, 1: 90 });
  close(layout.motors[0].position, [0, 0, -1]); close(layout.motors[0].direction, [0, 1, 0]);
  close(layout.joints[1].axis, [-1, 0, 0]);
});
it('uses transmission ratios by chain position for each motor', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.motors = config.motors.slice(0, 2).map((motor, index) => ({ ...motor, position: [1, 0, 0],
    joints: [{ servo: 3, ratio: index ? -2 : .5, axis: [0, 0, 1], origin: [0, 0, 0] }] }));
  const { motors } = resolveActuatorLayout(config, { 2: 90 });
  close(motors[0].position, [Math.SQRT1_2, Math.SQRT1_2, 0]); close(motors[1].position, [-1, 0, 0]);
});
it('uses each motor’s own axis and pivot when the same servo drives several motors', () => {
  const config = actuatorConfiguration(actuatorValues());
  config.motors = [
    { ...config.motors[0], position: [2, 0, 0], direction: [0, 0, 1], joints: [{ servo: 1, ratio: 1, axis: [0, 0, 1], origin: [1, 0, 0] }] },
    { ...config.motors[1], position: [2, 0, 0], direction: [0, 0, 1], joints: [{ servo: 1, ratio: 1, axis: [0, 1, 0], origin: [0, 0, 0] }] },
  ];
  const layout = resolveActuatorLayout(config, { 0: 90 });
  close(layout.motors[0].position, [1, 1, 0]); close(layout.motors[0].direction, [0, 0, 1]);
  close(layout.motors[1].position, [0, 0, -2]); close(layout.motors[1].direction, [1, 0, 0]);
  expect(layout.joints.map(joint => [joint.motor, joint.slot, joint.servo])).toEqual([[0, 0, 0], [1, 0, 0]]);
});
it('does not use unused axes or origins in the kinematic chain', () => {
  const config = actuatorConfiguration(actuatorValues());
  const before = resolveActuatorLayout(config, { 0: 30 });
  for (const motor of config.motors) for (const joint of motor.joints.slice(2)) { joint.axis = [0, 0, 0]; joint.origin = [1e10, 1e10, 1e10]; }
  expect(resolveActuatorLayout(config, { 0: 30 })).toEqual(before);
});
it('shifts the full logical travel by trim without changing its span or applying trim to geometry', () => {
  const servo = { ...actuatorConfiguration(actuatorValues()).servos[0], trim: 10, rate: 0 };
  expect(servoResponse(servo, 0, 0, 0)).toMatchObject({ angle: 0, pulse: 1556 });
  expect(servoResponse(servo, -100, 0, 0)).toMatchObject({ angle: -100, pulse: 1000 });
  expect(servoResponse(servo, 90, 0, 0)).toMatchObject({ angle: 80, pulse: 2000 });
  expect(servoResponse({ ...servo, reverse: true }, -100, 0, 0)).toMatchObject({ angle: -100, pulse: 2000 });
  expect(servoResponse({ ...servo, reverse: true }, 90, 0, 0)).toMatchObject({ angle: 80, pulse: 1000 });
  expect(servoResponse({ ...servo, rate: 100 }, 90, 0, .01)).toMatchObject({ angle: 1, pulse: 1561 });
});
it('reverses immediately from the applied endpoint without a hidden slew state outside travel', () => {
  const servo = { ...actuatorConfiguration(actuatorValues()).servos[0], trim: 10, rate: 100 };
  const endpoint = servoResponse(servo, 90, 80, .1)!;
  expect(endpoint.angle).toBe(80);
  const reversing = servoResponse(servo, 0, endpoint.angle, .01)!;
  expect(reversing.angle).toBe(79);
});
it.each([[-215, 500], [-90, 1500], [0, 2220], [35, 2500]])('matches the documented 250-degree servo at %s degrees', (angle, pulse) => {
  const servo = { ...actuatorConfiguration(actuatorValues()).servos[0], min: -125, max: 125, pulseMin: 500, pulseMax: 2500, trim: 90, rate: 0 };
  expect(servoResponse(servo, angle, 0, 0)).toEqual({ angle, pulse });
});
it('supports negative trim and returns to the nearest endpoint when logical zero is unreachable', () => {
  const servo = { ...actuatorConfiguration(actuatorValues()).servos[0], trim: -10, rate: 0 };
  expect(servoResponse(servo, 100, 0, 0)).toEqual({ angle: 100, pulse: 2000 });
  expect(servoResponse(servo, -100, 0, 0)).toEqual({ angle: -80, pulse: 1000 });
  expect(servoResponse({ ...servo, min: -10, max: 10, trim: 30 }, 0, -30, 0)).toEqual({ angle: -20, pulse: 2000 });
  expect(servoResponse({ ...servo, min: -10, max: 10, trim: -30 }, 0, 30, 0)).toEqual({ angle: 20, pulse: 1000 });
});
