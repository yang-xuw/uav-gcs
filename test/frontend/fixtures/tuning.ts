import type { MavlinkParameterValue } from '@src/models/session';
import type { ParameterDefinitions } from '@src/models/parameters';

export function tuningParameters(sessionId = 'tuning'): MavlinkParameterValue[] {
  const arrays = [
    ['control.pid.rate_kp', [1, 2, 3], 100], ['control.pid.rate_ki', [.1, .2, .3], 100], ['control.pid.rate_kd', [.01, .02, .03], 10],
    ['control.pid.attitude_kp', [4, 4, 2], 30], ['control.pid.position_kp', [1, 1, 1], 20],
    ['control.pid.velocity_kp', [2, 2, 2], 30], ['control.pid.velocity_ki', [0, 0, 0], 20], ['control.pid.velocity_kd', [0, 0, 0], 10],
  ] as const;
  const scalars = [
    ['control.pid.derivative_hz', 30, 1, 200], ['control.hover_thrust', .5, .05, .9],
    ['control.limit.max_rate', 3, .1, 15], ['control.limit.max_torque', 10, .1, 100],
    ['control.limit.integral_limit', 2, 0, 30], ['control.limit.max_thrust', .9, .1, 1],
    ['control.limit.max_tilt', .6, .05, 1.4], ['control.limit.max_velocity', 2, .1, 20], ['control.limit.max_acceleration', 5, .1, 30],
  ] as const;
  return [
    ...arrays.map(([name, value, max]) => ({ name, value: [...value], elementCount: 3, valueSize: 12, metadata: { min: [0, 0, 0], max: [max, max, max] } })),
    ...scalars.map(([name, value, min, max]) => ({ name, value, elementCount: 1, valueSize: 4, metadata: { min, max } })),
  ].map((record, index) => ({ sessionId, systemId: 2, componentId: 1, protocol: 'hammer', parameterId: 0x4100 + index * 5,
    paramIndex: index, paramCount: arrays.length + scalars.length, paramType: 'HAMMER_PARAM_TYPE_6', timestampMs: Date.now(), ...record }));
}
export function tuningDefinitions(sessionId = 'tuning'): ParameterDefinitions {
  return { sessionId, systemId: 2, componentId: 1, metadataHash: 'control-schema-1', timestampMs: Date.now(), actuatorCapabilities: { state: 'missing', value: null, message: null } };
}
