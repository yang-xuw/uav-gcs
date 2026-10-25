import type { DecodedMessage } from '../../../models/session';
import type { ControlMetric } from '../../../models/mavlink/telemetry';

const ATTITUDE_MASK: Record<string, number> = { BODY_ROLL_RATE_IGNORE: 1, BODY_PITCH_RATE_IGNORE: 2, BODY_YAW_RATE_IGNORE: 4, THRUST_BODY_SET: 32, THROTTLE_IGNORE: 64, ATTITUDE_IGNORE: 128 };
const POSITION_MASK: Record<string, number> = { X_IGNORE: 1, Y_IGNORE: 2, Z_IGNORE: 4, VX_IGNORE: 8, VY_IGNORE: 16, VZ_IGNORE: 32,
  AX_IGNORE: 64, AY_IGNORE: 128, AZ_IGNORE: 256, FORCE_SET: 512, YAW_IGNORE: 1024, YAW_RATE_IGNORE: 2048 };


function maskValue(raw: unknown, prefix: string, flags: Record<string, number>): number | null {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 0 && raw <= 65535 ? raw : null;
  if (typeof raw !== 'string') return null;
  if (!raw.trim()) return 0; // serde bitflags serializes an empty mask as an empty string.
  let mask = 0;
  for (const token of raw.split('|').map(token => token.trim())) {
    const value = token.startsWith(prefix) ? flags[token.slice(prefix.length)] : /^(?:0x[\da-f]+|\d+)$/i.test(token) ? Number(token) : undefined;
    if (value === undefined || !Number.isInteger(value) || value < 0 || value > 65535) return null;
    mask |= value;
  }
  return mask;
}
function quaternionEuler(q: number[]): number[] {
  const norm = Math.hypot(...q);
  if (q.length !== 4 || !q.every(Number.isFinite) || norm < 1e-12) return [NaN, NaN, NaN];
  const [w, x, y, z] = q.map(value => value / norm);
  return [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
    Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))), Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))];
}
export function controlTelemetry(message: DecodedMessage): Array<[ControlMetric, number[]]> {
  const fields = Object.fromEntries(message.fields.map(field => [field.key, field.value]));
  const number = (key: string) => typeof fields[key] === 'number' && Number.isFinite(fields[key]) ? fields[key] as number : NaN;
  const degrees = (values: number[]) => values.map(value => value === 0 ? 0 : value * 180 / Math.PI);
  const rates = () => [number('rollspeed'), number('pitchspeed'), number('yawspeed')];
  switch (message.messageName) {
    case 'ATTITUDE': return [['attitude', degrees([number('roll'), number('pitch'), number('yaw')])], ['rate', degrees(rates())]];
    case 'ATTITUDE_QUATERNION': return [['attitude', degrees(quaternionEuler([number('q1'), number('q2'), number('q3'), number('q4')]))], ['rate', degrees(rates())]];
    case 'ATTITUDE_TARGET': {
      const mask = maskValue(fields.type_mask, 'ATTITUDE_TARGET_TYPEMASK_', ATTITUDE_MASK);
      const angles = mask !== null && !(mask & 128) ? quaternionEuler([number('q_0'), number('q_1'), number('q_2'), number('q_3')]) : [NaN, NaN, NaN];
      const rates = ['body_roll_rate', 'body_pitch_rate', 'body_yaw_rate'].map((key, axis) => mask !== null && !(mask & (1 << axis)) ? number(key) : NaN);
      return [['attitude', degrees(angles)], ['rate', degrees(rates)]];
    }
    case 'LOCAL_POSITION_NED': return [['position', [number('x'), number('y'), number('z')]], ['velocity', [number('vx'), number('vy'), number('vz')]]];
    case 'POSITION_TARGET_LOCAL_NED': {
      const ned = fields.coordinate_frame === 'MAV_FRAME_LOCAL_NED' || fields.coordinate_frame === 1;
      const mask = maskValue(fields.type_mask, 'POSITION_TARGET_TYPEMASK_', POSITION_MASK);
      const values = ['x', 'y', 'z', 'vx', 'vy', 'vz'].map((key, index) => ned && mask !== null && !(mask & (1 << index)) ? number(key) : NaN);
      return [['position', values.slice(0, 3)], ['velocity', values.slice(3)]];
    }
    default: return [];
  }
}

