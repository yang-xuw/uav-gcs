import { ACTUATOR_FIELDS, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS, type ActuatorValues } from '@src/models/actuators';
import type { MavlinkParameterValue } from '@src/models/session';

export function actuatorParameters(): MavlinkParameterValue[] {
  const defaults: Record<string, number> = { frequency_hz: 50, angle_min_deg: -90, angle_max_deg: 90, pulse_min_us: 1000, pulse_max_us: 2000,
    trim_deg: 0, rate_limit_deg_s: 360, km: .03 };
  const values: ActuatorValues = {};
  for (const field of ACTUATOR_FIELDS) {
    const key = field.name.split('.').at(-1)!;
    values[field.id] = field.type === 1 ? false : field.count === 1 ? defaults[key] ?? 0
      : key === 'direction' ? [0, 0, 1] : key === 'tilt_axes' ? Array.from({ length: 48 }, (_, component) => component % 3 === 0 ? 1 : 0) : Array(field.count).fill(key === 'tilt_ratios' ? 1 : 0);
  }
  Object.assign(values, { [COMMON_FIELDS.motorCount.id]: 4, [COMMON_FIELDS.servoCount.id]: 3,
    [COMMON_FIELDS.updateRate.id]: 500, [COMMON_FIELDS.timeout.id]: 50, [COMMON_FIELDS.dshot.id]: 600 });
  const positions = [[.15, -.15, .04], [-.15, .15, 0], [.15, .15, .04], [-.15, -.15, 0]];
  for (let index = 0; index < 4; index++) {
    values[MOTOR_FIELDS.port.id + index] = index + 1;
    values[MOTOR_FIELDS.position.id + index] = positions[index];
    values[MOTOR_FIELDS.km.id + index] = index % 2 ? -.03 : .03;
    values[MOTOR_FIELDS.tilt_servos.id + index] = [1, index === 0 || index === 2 ? 2 : 3, ...Array(14).fill(0)];
    values[MOTOR_FIELDS.tilt_axes.id + index] = [1, 0, 0, 0, 1, 0, ...Array.from({ length: 42 }, (_, component) => component % 3 === 0 ? 1 : 0)];
    values[MOTOR_FIELDS.tilt_origins.id + index] = [0, 0, 0, index === 0 || index === 2 ? .15 : -.15, 0, index === 0 || index === 2 ? .04 : 0, ...Array(42).fill(0)];
  }
  for (let index = 0; index < 3; index++) values[SERVO_FIELDS.port.id + index] = 5 + index;
  return ACTUATOR_FIELDS.map((field, paramIndex) => ({ sessionId: 'actuators', systemId: 2, componentId: 1,
    protocol: 'hammer', parameterId: field.id, name: field.name, value: values[field.id], paramType: `HAMMER_PARAM_TYPE_${field.type}`,
    elementCount: field.count, valueSize: field.count * (field.type === 1 ? 1 : 4), paramIndex, paramCount: ACTUATOR_FIELDS.length,
    timestampMs: 100, metadata: { ...(field.unit ? { unit: field.unit } : {}), min: field.min, max: field.max,
      ...(field.normalized ? { normLimits: [.999, 1.001] } : {}) } }));
}
export const actuatorValues = () => Object.fromEntries(actuatorParameters().map(param => [param.parameterId!, param.value]));
