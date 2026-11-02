import { describe, expect, it } from 'vitest';
import { ACTUATOR_FIELDS, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS } from '@src/models/mavlink/hammer/actuators';
import { actuatorSnapshot, assignActuatorPort, setTiltChain, tiltChainEntries } from '@src/services/mavlink/hammer/actuators/configuration';
import { validateActuators } from '@src/services/mavlink/hammer/actuators/validation';
import { actuatorCapabilities, actuatorParameters, actuatorValues } from '../../../../fixtures/actuators';

describe('actuator configuration', () => {
  const capabilities = actuatorCapabilities();
  it('binds stable IDs only when names, wire types and array shapes agree', () => {
    const params = actuatorParameters();
    expect(actuatorSnapshot(params).missing).toEqual([]);
    const position = params.find(param => param.name === 'motor.output[0].position')!;
    position.elementCount = 1;
    expect(actuatorSnapshot(params).missing).toContain(position.name);
  });
  it('matches the new contiguous motor IDs and 192-byte per-motor geometry arrays', () => {
    const fields = ACTUATOR_FIELDS.filter(field => field.owner?.kind === 'motor' && field.owner.index === 0 && field.name !== 'motor.output[0].port');
    expect(fields.map(field => [field.name.split('.').at(-1), field.id, field.count])).toEqual([
      ['position', 0x800, 3], ['direction', 0x810, 3], ['km', 0x820, 1], ['tilt_servos', 0x830, 16],
      ['tilt_ratios', 0x840, 16], ['tilt_axes', 0x850, 48], ['tilt_origins', 0x860, 48],
    ]);
    expect(new Set(ACTUATOR_FIELDS.map(field => field.id)).size).toBe(ACTUATOR_FIELDS.length);
    expect(ACTUATOR_FIELDS.some(field => /rotation_axis|rotation_origin/.test(field.name))).toBe(false);
    const params = actuatorParameters();
    for (const id of [0x850, 0x860]) expect(params.find(param => param.parameterId === id)).toMatchObject({ elementCount: 48, valueSize: 192, paramType: 'HAMMER_PARAM_TYPE_6' });
    const axes = params.find(param => param.parameterId === 0x850)!;
    axes.elementCount = 3; axes.valueSize = 12;
    expect(actuatorSnapshot(params).missing).toContain(axes.name);
  });
  it('rejects old ID meanings rather than treating the old direction vector as km', () => {
    const params = actuatorParameters();
    Object.assign(params.find(param => param.parameterId === 0x820)!, { name: 'motor.output[0].direction', elementCount: 3, valueSize: 12, value: [0, 0, 1] });
    const snapshot = actuatorSnapshot(params);
    expect(snapshot.missing).toContain('motor.output[0].km');
    expect(snapshot.values[0x820]).toBeUndefined();
  });
  it('moves, deletes and adds complete joints while packing the four arrays together', () => {
    const entries = tiltChainEntries(actuatorValues(), 0).slice(0, 2);
    entries[0] = { servo: 3, ratio: -.5, axis: [0, 0, 1], origin: [.2, .3, .4] };
    const reordered = setTiltChain(0, [entries[1], entries[0]]);
    expect((reordered[MOTOR_FIELDS.tilt_servos.id] as number[]).slice(0, 2)).toEqual([2, 3]);
    expect((reordered[MOTOR_FIELDS.tilt_ratios.id] as number[]).slice(0, 2)).toEqual([1, -.5]);
    expect((reordered[MOTOR_FIELDS.tilt_axes.id] as number[]).slice(0, 6)).toEqual([0, 1, 0, 0, 0, 1]);
    expect((reordered[MOTOR_FIELDS.tilt_origins.id] as number[]).slice(0, 6)).toEqual([.15, 0, .04, .2, .3, .4]);
    const compacted = setTiltChain(0, [entries[0]]);
    expect((compacted[MOTOR_FIELDS.tilt_axes.id] as number[]).slice(3, 6)).toEqual([1, 0, 0]);
    expect((compacted[MOTOR_FIELDS.tilt_origins.id] as number[]).slice(3)).toEqual(Array(45).fill(0));
    expect(compacted[MOTOR_FIELDS.tilt_axes.id]).toHaveLength(48);
    expect(compacted[MOTOR_FIELDS.tilt_origins.id]).toHaveLength(48);
  });
  it('accepts a noncoplanar layout, negative transmission and unlimited servo rate', () => {
    const values = actuatorValues();
    values[SERVO_FIELDS.rate_limit_deg_s.id] = 0;
    values[MOTOR_FIELDS.tilt_ratios.id] = [-2, .5, ...Array(14).fill(1)];
    expect(validateActuators(values, {}, capabilities, actuatorParameters())).toEqual([]);
  });
  it('validates board resources as a whole rather than using parameter capacity', () => {
    const values = actuatorValues();
    values[MOTOR_FIELDS.port.id] = 12;
    values[SERVO_FIELDS.port.id] = 2;
    const messages = validateActuators(values, {}, capabilities, actuatorParameters()).map(issue => issue.message).join(' ');
    expect(messages).toContain('DShot output');
    expect(messages).toContain('assigned to both');
    expect(messages).toContain('cannot share this group');
    values[COMMON_FIELDS.motorCount.id] = 5;
    expect(validateActuators(values, {}, capabilities, actuatorParameters()).some(issue => issue.message.includes('4 DShot channels'))).toBe(true);
  });
  it('checks chain termination, duplicate references, disabled servos, ratios and vector norms', () => {
    const values = actuatorValues();
    values[MOTOR_FIELDS.tilt_servos.id] = [1, 0, 3, ...Array(13).fill(0)];
    values[MOTOR_FIELDS.tilt_servos.id + 1] = [2, 2, ...Array(14).fill(0)];
    values[MOTOR_FIELDS.tilt_servos.id + 2] = [4, ...Array(15).fill(0)];
    values[MOTOR_FIELDS.tilt_ratios.id + 3] = [0, ...Array(15).fill(1)];
    values[MOTOR_FIELDS.tilt_axes.id] = [0, 0, 0, ...(values[MOTOR_FIELDS.tilt_axes.id] as number[]).slice(3)];
    const ids = validateActuators(values, {}, capabilities, actuatorParameters()).flatMap(issue => issue.fieldIds);
    for (const id of [MOTOR_FIELDS.tilt_servos.id, MOTOR_FIELDS.tilt_servos.id + 1, MOTOR_FIELDS.tilt_servos.id + 2, MOTOR_FIELDS.tilt_ratios.id + 3, MOTOR_FIELDS.tilt_axes.id]) expect(ids).toContain(id);
  });
  it('checks active XYZ triples separately and ignores zero axes in unused slots', () => {
    const values = actuatorValues();
    values[MOTOR_FIELDS.tilt_axes.id] = [1, 0, 0, 0, 1, 0, ...Array(42).fill(0)];
    expect(validateActuators(values, {}, capabilities, actuatorParameters())).toEqual([]);
    (values[MOTOR_FIELDS.tilt_axes.id] as number[])[4] = 2;
    expect(validateActuators(values, {}, capabilities, actuatorParameters()).find(issue => issue.fieldIds.includes(MOTOR_FIELDS.tilt_axes.id))?.message).toContain('tilt 2');
  });
  it('checks PWM group frequencies, pulse period and angle endpoints', () => {
    const values = actuatorValues();
    values[SERVO_FIELDS.frequency_hz.id] = 500;
    values[SERVO_FIELDS.pulse_max_us.id] = 2500;
    values[SERVO_FIELDS.angle_min_deg.id + 1] = 0;
    values[SERVO_FIELDS.angle_max_deg.id + 1] = 0;
    const text = validateActuators(values, {}, capabilities, actuatorParameters()).map(issue => issue.message).join(' ');
    expect(text).toContain('2000 μs'); expect(text).toContain('frequency must match'); expect(text).toContain('minimum angle');
  });
  it('accepts trim larger than the calibrated span when individual parameter values are valid', () => {
    const values = actuatorValues();
    values[SERVO_FIELDS.angle_min_deg.id] = -10;
    values[SERVO_FIELDS.angle_max_deg.id] = 10;
    values[SERVO_FIELDS.trim_deg.id] = 30;
    expect(validateActuators(values, {}, capabilities, actuatorParameters())).toEqual([]);
  });
  it('preserves disabled entries until enabled and swaps ports without renumbering outputs', () => {
    const values = actuatorValues();
    values[MOTOR_FIELDS.port.id + 7] = 32;
    expect(validateActuators(values, {}, capabilities, actuatorParameters())).toEqual([]);
    expect(assignActuatorPort(values, { kind: 'motor', index: 0 }, 3)).toEqual({ [MOTOR_FIELDS.port.id]: 3, [MOTOR_FIELDS.port.id + 2]: 1 });
  });
});
