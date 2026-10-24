import type { MavlinkParameterValue } from '@src/models/session';

export const hammerParameter = (patch: Partial<MavlinkParameterValue> = {}): MavlinkParameterValue => ({
  sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', parameterId: 42,
  name: 'control.rate.roll.kp', value: 0.15, paramType: 'HAMMER_PARAM_TYPE_6', elementCount: 1, valueSize: 4,
  paramIndex: 0, paramCount: 8, timestampMs: 100, metadata: { description: 'Roll rate proportional gain', unit: '', defaultValue: 0.1, min: 0, max: 2 }, ...patch,
});
export const hammerParameters: MavlinkParameterValue[] = [
  hammerParameter(),
  hammerParameter({ parameterId: 43, paramIndex: 1, name: 'control.rate.roll.ki', value: 0.04, metadata: { description: 'Roll rate integral gain', defaultValue: 0.03, min: 0, max: 1 } }),
  hammerParameter({ parameterId: 44, paramIndex: 2, name: 'control.rate.pitch.kp', value: 0.18, metadata: { description: 'Pitch rate proportional gain', min: 0, max: 2 } }),
  hammerParameter({ parameterId: 45, paramIndex: 3, name: 'control.rate.pitch.ki', value: 0.05, metadata: { description: 'Pitch rate integral gain', min: 0, max: 1 } }),
  hammerParameter({ parameterId: 90, paramIndex: 4, name: 'sensors.imu.orientation', value: [0, 0, 1], elementCount: 3, valueSize: 12,
    metadata: { description: 'IMU installation direction. The vector must have unit length.', defaultValue: [0, 0, 1], min: [-1, -1, -1], max: [1, 1, 1], normLimits: [1, 1] } }),
  hammerParameter({ parameterId: 120, paramIndex: 5, name: 'system.serial', value: '18446744073709551615', paramType: 'HAMMER_PARAM_TYPE_5', valueSize: 8, metadata: { description: '64-bit device serial number', defaultValue: '0' } }),
  hammerParameter({ parameterId: 121, paramIndex: 6, name: 'system.name', value: 'Flying Hammer', paramType: 'HAMMER_PARAM_TYPE_8', elementCount: 32, valueSize: 32, metadata: { description: 'Device display name', defaultValue: 'Flying Hammer' } }),
  hammerParameter({ parameterId: 122, paramIndex: 7, name: 'system.logging.enabled', value: true, paramType: 'HAMMER_PARAM_TYPE_1', valueSize: 1, metadata: { description: 'Enable flight logging', defaultValue: true } }),
];
export const rcModeMapParameter = (): MavlinkParameterValue => hammerParameter({
  parameterId: 0x702, paramIndex: 0, paramCount: 1, name: 'control.rc_map.mode_map', paramType: 'HAMMER_PARAM_TYPE_3',
  elementCount: 6, valueSize: 24, value: [0, 1, 2, 3, 4, 5],
  metadata: { description: 'Six ascending switch bins mapped to rate, attitude, altitude, position, onboard, offboard; applies while disarmed.',
    defaultValue: [0, 1, 2, 3, 4, 5], min: [0, 0, 0, 0, 0, 0], max: [5, 5, 5, 5, 5, 5],
    values: ['Rate', 'Attitude', 'Altitude', 'Position', 'Onboard', 'Offboard'].map((label, value) => ({ value, label })) },
});
export const px4Parameters: MavlinkParameterValue[] = [
  { sessionId: 'params', systemId: 1, componentId: 1, name: 'MPC_XY_VEL_MAX', value: 12, paramType: 'MAV_PARAM_TYPE_REAL32', paramIndex: 0, paramCount: 2, timestampMs: 100 },
  { sessionId: 'params', systemId: 1, componentId: 1, name: 'SYS_AUTOSTART', value: 4001, paramType: 'MAV_PARAM_TYPE_INT32', paramIndex: 1, paramCount: 2, timestampMs: 100 },
];
