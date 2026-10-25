import { describe, expect, it } from 'vitest';
import { COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS } from '@src/models/mavlink/hammer/actuators';
import { validateActuators } from '@src/services/mavlink/hammer/actuators/validation';
import { assignActuatorPort } from '@src/services/mavlink/hammer/actuators/configuration';
import { actuatorCapabilities, actuatorParameters, actuatorValues } from '../../../../fixtures/actuators';

describe('device output capabilities', () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])('treats protocol=%s and rate=%s constraints independently', (sharedProtocol, sharedRate) => {
    const capabilities = actuatorCapabilities(), values = actuatorValues();
    capabilities.ports.forEach(port => { port.group = 17; });
    capabilities.groups = [{ id: 17, sharedProtocol, sharedRate }];
    values[SERVO_FIELDS.frequency_hz.id] = 100;
    const errors = validateActuators(values, {}, capabilities, actuatorParameters()).map(issue => issue.message).join('\n');
    expect(errors.includes('cannot share this group')).toBe(sharedProtocol);
    expect(errors.includes('frequency must match')).toBe(sharedRate);
    values[SERVO_FIELDS.frequency_hz.id] = 50;
    const equal = validateActuators(values, {}, capabilities, actuatorParameters()).map(issue => issue.message).join('\n');
    expect(equal).not.toContain('frequency must match'); // PWM 50 Hz is not compared with DShot600.
  });
  it('counts DShot channels across all groups and ignores disabled outputs', () => {
    const capabilities = actuatorCapabilities(), values = actuatorValues();
    values[MOTOR_FIELDS.port.id + 2] = 9; values[MOTOR_FIELDS.port.id + 3] = 10;
    capabilities.limits.maxDshotChannels = 3;
    const check = () => validateActuators(values, {}, capabilities, actuatorParameters());
    expect(check().some(issue => issue.message.includes('3 DShot channels in total'))).toBe(true);
    values[COMMON_FIELDS.motorCount.id] = 3;
    values[MOTOR_FIELDS.port.id + 3] = 0;
    expect(check()).toEqual([]);
  });
  it('honors non-exclusive ports without swapping another output', () => {
    const capabilities = actuatorCapabilities(), values = actuatorValues();
    capabilities.limits.exclusivePorts = false;
    const patch = assignActuatorPort(values, { kind: 'motor', index: 0 }, 2, false);
    expect(patch).toEqual({ [MOTOR_FIELDS.port.id]: 2 });
    expect(validateActuators({ ...values, ...patch }, {}, capabilities, actuatorParameters())).toEqual([]);
    capabilities.limits.exclusivePorts = true;
    expect(validateActuators({ ...values, ...patch }, {}, capabilities, actuatorParameters()).some(issue => issue.message.includes('assigned to both'))).toBe(true);
  });
  it('uses the device enum and PWM range rather than historical rates', () => {
    const capabilities = actuatorCapabilities(), values = actuatorValues(), parameters = actuatorParameters();
    parameters.find(param => param.parameterId === COMMON_FIELDS.dshot.id)!.metadata!.values = [{ value: 2400, label: 'Fast DShot' }];
    values[COMMON_FIELDS.dshot.id] = 2400;
    expect(validateActuators(values, {}, capabilities, parameters)).toEqual([]);
    values[COMMON_FIELDS.dshot.id] = 600;
    expect(validateActuators(values, {}, capabilities, parameters).some(issue => issue.fieldIds.includes(COMMON_FIELDS.dshot.id))).toBe(true);
    values[COMMON_FIELDS.dshot.id] = 2400;
    parameters.find(param => param.parameterId === SERVO_FIELDS.frequency_hz.id)!.metadata!.max = 40;
    expect(validateActuators(values, {}, capabilities, parameters).some(issue => issue.fieldIds.includes(SERVO_FIELDS.frequency_hz.id))).toBe(true);
  });
  it('does not infer ports or enum choices when device definitions are absent', () => {
    expect(validateActuators(actuatorValues(), {}, undefined, []).map(issue => issue.message)).toEqual(expect.arrayContaining([
      'Device output capabilities are unavailable.', 'The device did not provide DShot rate options.',
    ]));
  });
});
