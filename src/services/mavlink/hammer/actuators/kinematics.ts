import type { ActuatorConfiguration, ServoConfiguration, Vec3 } from '../../../../models/mavlink/hammer/actuators';

type Mat3 = [number, number, number, number, number, number, number, number, number];
const identity = (): Mat3 => [1, 0, 0, 0, 1, 0, 0, 0, 1];
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const apply = (m: Mat3, v: Vec3): Vec3 => [0, 1, 2].map(row => m[row * 3] * v[0] + m[row * 3 + 1] * v[1] + m[row * 3 + 2] * v[2]) as Vec3;
function multiply(a: Mat3, b: Mat3): Mat3 {
  return Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((sum, k) => sum + a[Math.floor(i / 3) * 3 + k] * b[k * 3 + i % 3], 0)) as Mat3;
}
export function normalized(axis: Vec3): Vec3 | null {
  const length = Math.hypot(...axis);
  return Number.isFinite(length) && length > 1e-12 ? axis.map(value => value / length) as Vec3 : null;
}
function rotation(axis: Vec3, degrees: number): Mat3 {
  const [x, y, z] = axis, angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t*x*x+c, t*x*y-s*z, t*x*z+s*y, t*x*y+s*z, t*y*y+c, t*y*z-s*x, t*x*z-s*y, t*y*z+s*x, t*z*z+c];
}
export interface MotorPose { index: number; position: Vec3; direction: Vec3; servos: number[] }
export interface JointPose { servo: number; motor: number; slot: number; origin: Vec3; axis: Vec3 }
export interface ActuatorLayout { motors: MotorPose[]; joints: JointPose[] }
export function resolveActuatorLayout(config: ActuatorConfiguration, angles: Record<number, number>): ActuatorLayout {
  const motors: MotorPose[] = [], joints: JointPose[] = [];
  for (const motor of config.motors) {
    let r = identity(), t: Vec3 = [0, 0, 0], valid = motor.position.every(Number.isFinite), ended = false;
    const seen = new Set<number>(), branch: JointPose[] = [];
    for (let slot = 0; slot < motor.joints.length; slot++) {
      const joint = motor.joints[slot], id = joint.servo;
      if (id === 0) { ended = true; continue; }
      const servo = config.servos[id - 1], axis = normalized(joint.axis), ratio = joint.ratio;
      if (ended || seen.has(id) || !servo || !axis || !joint.origin.every(Number.isFinite) || !Number.isFinite(ratio) || ratio === 0) { valid = false; break; }
      seen.add(id);
      branch.push({ servo: id - 1, motor: motor.index, slot, origin: plus(apply(r, joint.origin), t), axis: apply(r, axis) });
      const q = rotation(axis, ratio * (angles[id - 1] ?? 0));
      // Zero-pose axes are in the body frame. Parent-to-child order is T = T0 * T1 * … .
      t = plus(t, apply(r, minus(joint.origin, apply(q, joint.origin))));
      r = multiply(r, q);
    }
    const direction = normalized(motor.direction);
    if (valid && direction) {
      const position = plus(apply(r, motor.position), t), rotated = apply(r, direction);
      if (position.every(Number.isFinite) && rotated.every(Number.isFinite)) { motors.push({ index: motor.index, position, direction: rotated, servos: [...seen] }); joints.push(...branch); }
    }
  }
  return { motors, joints };
}
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
export function servoResponse(servo: ServoConfiguration, command: number, previous: number, dt: number) {
  if (![servo.min, servo.max, servo.trim, servo.pulseMin, servo.pulseMax, servo.rate, command, previous, dt].every(Number.isFinite)
    || servo.min >= servo.max || servo.pulseMin >= servo.pulseMax || servo.rate < 0 || dt < 0) return null;
  const target = clamp(command, servo.min, servo.max);
  const next = servo.rate === 0 ? target : previous + clamp(target - previous, -servo.rate * dt, servo.rate * dt);
  const calibrated = clamp(next + servo.trim, servo.min, servo.max);
  const fraction = (calibrated - servo.min) / (servo.max - servo.min);
  return { limitedAngle: next, angle: calibrated - servo.trim, pulse: Math.round(servo.pulseMin + (servo.reverse ? 1 - fraction : fraction) * (servo.pulseMax - servo.pulseMin)) };
}
