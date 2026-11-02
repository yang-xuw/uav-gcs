import type { ActuatorConfiguration, ServoConfiguration } from '../../../../models/mavlink/hammer/actuators';
import { resolveActuatorGeometry } from '../../../actuatorGeometry';

export function resolveActuatorLayout(config: ActuatorConfiguration, angles: Record<number, number>) {
  const radians = Object.fromEntries(Object.entries(angles).map(([key, value]) => [key, value * Math.PI / 180]));
  return resolveActuatorGeometry({ motors: config.motors, servoCount: config.servos.length }, radians);
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
type ServoCalibration = Pick<ServoConfiguration, 'min' | 'max' | 'trim'>;

export function servoLogicalRange(servo: ServoCalibration) {
  return { min: servo.min - servo.trim, max: servo.max - servo.trim };
}

export function clampServoTarget(servo: ServoCalibration, angle: number) {
  const range = servoLogicalRange(servo);
  return clamp(angle, range.min, range.max);
}

export function servoResponse(servo: ServoConfiguration, command: number, previous: number, dt: number) {
  if (![servo.min, servo.max, servo.trim, servo.pulseMin, servo.pulseMax, servo.rate, command, previous, dt].every(Number.isFinite)
    || servo.min >= servo.max || servo.pulseMin >= servo.pulseMax || servo.rate < 0 || dt < 0) return null;
  const target = clampServoTarget(servo, command);
  const next = servo.rate === 0 ? target : previous + clamp(target - previous, -servo.rate * dt, servo.rate * dt);
  const calibrated = clamp(next + servo.trim, servo.min, servo.max);
  const fraction = (calibrated - servo.min) / (servo.max - servo.min);
  return { angle: calibrated - servo.trim, pulse: Math.round(servo.pulseMin + (servo.reverse ? 1 - fraction : fraction) * (servo.pulseMax - servo.pulseMin)) };
}
