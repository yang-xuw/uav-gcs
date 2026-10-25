import type { NamedConfigurationDraft, NumericConfigurationSnapshot } from './parameterConfiguration';
import type { TuningResponses } from './tuningTelemetry';

export const TUNING_FIELDS = {
  rateP: { name: 'control.pid.rate_kp', label: 'Angular rate P', type: 6, count: 3 },
  rateI: { name: 'control.pid.rate_ki', label: 'Angular rate I', type: 6, count: 3 },
  rateD: { name: 'control.pid.rate_kd', label: 'Angular rate D', type: 6, count: 3 },
  attitudeP: { name: 'control.pid.attitude_kp', label: 'Attitude P', type: 6, count: 3 },
  positionP: { name: 'control.pid.position_kp', label: 'Position P', type: 6, count: 3 },
  velocityP: { name: 'control.pid.velocity_kp', label: 'Velocity P', type: 6, count: 3 },
  velocityI: { name: 'control.pid.velocity_ki', label: 'Velocity I', type: 6, count: 3 },
  velocityD: { name: 'control.pid.velocity_kd', label: 'Velocity D', type: 6, count: 3 },
  derivativeHz: { name: 'control.pid.derivative_hz', label: 'Rate D filter', type: 6, count: 1 },
  hoverThrust: { name: 'control.hover_thrust', label: 'Gravity compensation thrust', type: 6, count: 1 },
  maxRate: { name: 'control.limit.max_rate', label: 'Body angular rate', type: 6, count: 1 },
  maxOutput: { name: 'control.limit.max_torque', label: 'Rate controller output', type: 6, count: 1 },
  integralLimit: { name: 'control.limit.integral_limit', label: 'I term output', type: 6, count: 1 },
  maxThrust: { name: 'control.limit.max_thrust', label: 'Thrust vector magnitude', type: 6, count: 1 },
  maxTilt: { name: 'control.limit.max_tilt', label: 'Underactuated tilt', type: 6, count: 1 },
  maxVelocity: { name: 'control.limit.max_velocity', label: 'Local velocity', type: 6, count: 1 },
  maxAcceleration: { name: 'control.limit.max_acceleration', label: 'Local acceleration', type: 6, count: 1 },
} as const;
export type TuningKey = keyof typeof TUNING_FIELDS;
export type TuningSnapshot = NumericConfigurationSnapshot<TuningKey>;
export interface TuningDraft extends NamedConfigurationDraft { view: 'attitude' | 'position' | 'limits'; responses?: TuningResponses }
export interface TuningConfigurationState { targets: Record<string, TuningDraft> }
