import { ACTUATOR_FIELDS, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS, actuatorFields, fieldId, fieldMatches,
  type ActuatorConfiguration, type ActuatorSelection, type ActuatorValues, type EditableVec3, type MotorConfiguration, type TiltChainEntry, type Vec3 } from '../../../../models/mavlink/hammer/actuators';
import type { ParameterScalar, ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';

export function actuatorSnapshot(params: MavlinkParameterValue[]) {
  const records = new Map(params.filter(param => param.protocol === 'hammer').map(param => [param.parameterId, param]));
  const values: ActuatorValues = {}, missing: string[] = [];
  for (const field of ACTUATOR_FIELDS) {
    const param = records.get(field.id);
    if (!param || !fieldMatches(field, param) || param.value === null) missing.push(field.name);
    else values[field.id] = param.value;
  }
  const signature = ACTUATOR_FIELDS.filter(field => values[field.id] !== undefined).map(field => `${field.id}:${field.name}:${field.type}:${field.count}`).join('|');
  return { values, missing, signature };
}
export const numeric = (value: ParameterValue | undefined): number => typeof value === 'number' ? value : NaN;
export function vector(value: ParameterValue | undefined, offset = 0): Vec3 {
  return [0, 1, 2].map(index => numeric(Array.isArray(value) ? value[offset + index] : undefined)) as Vec3;
}
export function tiltChainEntries(values: ActuatorValues, index: number): TiltChainEntry[] {
  const element = (field: keyof typeof MOTOR_FIELDS, slot: number): ParameterScalar => {
    const value = values[MOTOR_FIELDS[field].id + index];
    return Array.isArray(value) ? value[slot] ?? '' : '';
  };
  return Array.from({ length: 16 }, (_, slot) => ({
    servo: numeric(element('tilt_servos', slot)), ratio: element('tilt_ratios', slot),
    axis: [0, 1, 2].map(component => element('tilt_axes', 3 * slot + component)) as EditableVec3,
    origin: [0, 1, 2].map(component => element('tilt_origins', 3 * slot + component)) as EditableVec3,
  }));
}
export function activeMotorJoints(motor: MotorConfiguration) {
  const end = motor.joints.findIndex(joint => joint.servo === 0);
  return end < 0 ? motor.joints : motor.joints.slice(0, end);
}
export function enabledCount(value: ParameterValue | undefined): number {
  const count = numeric(value);
  return Number.isInteger(count) && count >= 0 && count <= 16 ? count : 0;
}
export function actuatorConfiguration(values: ActuatorValues): ActuatorConfiguration {
  const motors = Array.from({ length: enabledCount(values[COMMON_FIELDS.motorCount.id]) }, (_, index) => ({
    index, port: numeric(values[MOTOR_FIELDS.port.id + index]), position: vector(values[MOTOR_FIELDS.position.id + index]),
    direction: vector(values[MOTOR_FIELDS.direction.id + index]), km: numeric(values[MOTOR_FIELDS.km.id + index]),
    joints: tiltChainEntries(values, index).map(joint => ({
      servo: joint.servo, ratio: numeric(joint.ratio), axis: vector(joint.axis), origin: vector(joint.origin),
    })),
  }));
  const servos = Array.from({ length: enabledCount(values[COMMON_FIELDS.servoCount.id]) }, (_, index) => ({
    index, port: numeric(values[SERVO_FIELDS.port.id + index]), frequency: numeric(values[SERVO_FIELDS.frequency_hz.id + index]),
    min: numeric(values[SERVO_FIELDS.angle_min_deg.id + index]), max: numeric(values[SERVO_FIELDS.angle_max_deg.id + index]),
    pulseMin: numeric(values[SERVO_FIELDS.pulse_min_us.id + index]), pulseMax: numeric(values[SERVO_FIELDS.pulse_max_us.id + index]),
    trim: numeric(values[SERVO_FIELDS.trim_deg.id + index]), rate: numeric(values[SERVO_FIELDS.rate_limit_deg_s.id + index]),
    reverse: values[SERVO_FIELDS.reverse.id + index] === true,
  }));
  return { motors, servos, dshot: numeric(values[COMMON_FIELDS.dshot.id]) };
}
export function activeSelections(config: ActuatorConfiguration): ActuatorSelection[] {
  return [...config.motors.map(({ index }) => ({ kind: 'motor' as const, index })), ...config.servos.map(({ index }) => ({ kind: 'servo' as const, index }))];
}
export function relevantFields(values: ActuatorValues, edits: ActuatorValues) {
  const config = actuatorConfiguration(values);
  const ids = new Set([...Object.values(COMMON_FIELDS).map(field => field.id), ...Object.keys(edits).map(Number)]);
  activeSelections(config).forEach(owner => actuatorFields(owner).forEach(field => ids.add(field.id)));
  return ACTUATOR_FIELDS.filter(field => ids.has(field.id));
}
export function assignActuatorPort(values: ActuatorValues, owner: ActuatorSelection, port: number, exclusivePorts = true): ActuatorValues {
  const id = fieldId(owner, 'port'), previous = values[id];
  const occupied = exclusivePorts && activeSelections(actuatorConfiguration(values)).find(other => fieldId(other, 'port') !== id && values[fieldId(other, 'port')] === port && port > 0);
  return { [id]: port, ...(occupied ? { [fieldId(occupied, 'port')]: previous } : {}) };
}
export function setTiltChain(index: number, chain: TiltChainEntry[]): ActuatorValues {
  return {
    [MOTOR_FIELDS.tilt_servos.id + index]: Array.from({ length: 16 }, (_, slot) => chain[slot]?.servo ?? 0),
    [MOTOR_FIELDS.tilt_ratios.id + index]: Array.from({ length: 16 }, (_, slot) => chain[slot]?.ratio ?? 1),
    [MOTOR_FIELDS.tilt_axes.id + index]: Array.from({ length: 16 }, (_, slot) => chain[slot]?.axis ?? [1, 0, 0]).flat(),
    [MOTOR_FIELDS.tilt_origins.id + index]: Array.from({ length: 16 }, (_, slot) => chain[slot]?.origin ?? [0, 0, 0]).flat(),
  };
}
