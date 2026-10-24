import { ChannelSampleBuffer } from '../../data/ChannelSampleBuffer';
import type { ChannelSample, DecodedMessage } from '../../models/session';
import { parameterSourceKey } from '../../models/parameters';
import { EMPTY_TUNING_TELEMETRY, RESPONSE_STALE_MS, type AttitudeFeedback, type TuningAxis, type TuningMetric, type TuningTelemetry } from '../../models/tuningTelemetry';
import { decodedMetaNumber } from '../../store/session/mavlinkStats';

export interface TuningSource { systemId: number; componentId: number; peerId?: string }
const MESSAGES = new Set(['ATTITUDE', 'ATTITUDE_QUATERNION', 'ATTITUDE_TARGET', 'LOCAL_POSITION_NED', 'POSITION_TARGET_LOCAL_NED']);
const ATTITUDE_MASK: Record<string, number> = { BODY_ROLL_RATE_IGNORE: 1, BODY_PITCH_RATE_IGNORE: 2, BODY_YAW_RATE_IGNORE: 4, THRUST_BODY_SET: 32, THROTTLE_IGNORE: 64, ATTITUDE_IGNORE: 128 };
const POSITION_MASK: Record<string, number> = { X_IGNORE: 1, Y_IGNORE: 2, Z_IGNORE: 4, VX_IGNORE: 8, VY_IGNORE: 16, VZ_IGNORE: 32,
  AX_IGNORE: 64, AY_IGNORE: 128, AZ_IGNORE: 256, FORCE_SET: 512, YAW_IGNORE: 1024, YAW_RATE_IGNORE: 2048 };

export function tuningChannelKey(source: TuningSource, message: string, metric: TuningMetric, axis: TuningAxis): string {
  return `${messageKey(source, message)}/${metric}/${axis}`;
}
const messageKey = (source: TuningSource, message: string) => `$tuning/${encodeURIComponent(parameterSourceKey(source))}/${message}`;
const timeout = (intervalMs = 0) => Math.max(RESPONSE_STALE_MS, intervalMs * 3);
export function responseSeriesTimeout(telemetry: TuningTelemetry, channelKey: string): number {
  const group = channelKey.slice(0, channelKey.lastIndexOf('/'));
  return timeout(telemetry.timing[group.slice(0, group.lastIndexOf('/'))]?.intervalMs);
}
function sourceOf(message: DecodedMessage): TuningSource | null {
  const systemId = decodedMetaNumber(message, 'systemId'), componentId = decodedMetaNumber(message, 'componentId');
  return systemId !== null && componentId !== null && Number.isInteger(systemId) && Number.isInteger(componentId)
    && systemId > 0 && systemId <= 255 && componentId > 0 && componentId <= 255 ? { systemId, componentId, peerId: message.peerId } : null;
}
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
function frameValues(message: DecodedMessage): Array<[TuningMetric, number[]]> {
  const fields = Object.fromEntries(message.fields.map(field => [field.key, field.value]));
  const number = (key: string) => typeof fields[key] === 'number' && Number.isFinite(fields[key]) ? fields[key] as number : NaN;
  const fluDegrees = (values: number[]) => values.map((value, axis) => value === 0 ? 0 : value * (axis === 0 ? 1 : -1) * 180 / Math.PI);
  const rates = () => [number('rollspeed'), number('pitchspeed'), number('yawspeed')];
  switch (message.messageName) {
    case 'ATTITUDE': return [['attitude', fluDegrees([number('roll'), number('pitch'), number('yaw')])], ['rate', fluDegrees(rates())]];
    case 'ATTITUDE_QUATERNION': return [['attitude', fluDegrees(quaternionEuler([number('q1'), number('q2'), number('q3'), number('q4')]))], ['rate', fluDegrees(rates())]];
    case 'ATTITUDE_TARGET': {
      const mask = maskValue(fields.type_mask, 'ATTITUDE_TARGET_TYPEMASK_', ATTITUDE_MASK);
      const angles = mask !== null && !(mask & 128) ? quaternionEuler([number('q_0'), number('q_1'), number('q_2'), number('q_3')]) : [NaN, NaN, NaN];
      const rates = ['body_roll_rate', 'body_pitch_rate', 'body_yaw_rate'].map((key, axis) => mask !== null && !(mask & (1 << axis)) ? number(key) : NaN);
      return [['attitude', fluDegrees(angles)], ['rate', fluDegrees(rates)]];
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

export function appendTuningTelemetry(previous: TuningTelemetry | undefined, messages: DecodedMessage[]): TuningTelemetry | undefined {
  const current = previous ?? EMPTY_TUNING_TELEMETRY;
  const additions: Record<string, ChannelSample[]> = {}, angles = { ...current.angles }, timing = { ...current.timing };
  for (const message of messages) {
    if (!MESSAGES.has(message.messageName) || !Number.isFinite(message.timestampMs)) continue;
    const source = sourceOf(message); if (!source) continue;
    const group = messageKey(source, message.messageName), previousTiming = timing[group];
    const elapsed = previousTiming ? message.timestampMs - previousTiming.timestampMs : 0;
    if (elapsed < 0) continue;
    const gap = Boolean(previousTiming?.intervalMs && elapsed > timeout(previousTiming.intervalMs));
    const intervalMs = elapsed > 0 && !gap ? previousTiming?.intervalMs ? previousTiming.intervalMs * .8 + elapsed * .2 : elapsed : previousTiming?.intervalMs ?? 0;
    timing[group] = { timestampMs: message.timestampMs, intervalMs };
    for (const [metric, values] of frameValues(message)) for (let axis = 0; axis < 3; axis++) {
      const key = tuningChannelKey(source, message.messageName, metric, axis as TuningAxis), points = additions[key] ??= [];
      const last = points.at(-1) ?? current.samples[key]?.at(-1);
      if (last && message.timestampMs < last.timestampMs) continue;
      let value = values[axis];
      if (metric === 'attitude' && axis !== 1 && Number.isFinite(value)) {
        const own = angles[key];
        const peers = message.messageName === 'ATTITUDE_TARGET' ? ['ATTITUDE', 'ATTITUDE_QUATERNION'] : ['ATTITUDE_TARGET'];
        const other = peers.map(name => angles[tuningChannelKey(source, name, metric, axis as TuningAxis)]).filter(Boolean).sort((a, b) => b.timestampMs - a.timestampMs)[0];
        const reference = own && message.timestampMs - own.timestampMs <= timeout(intervalMs) ? own : other && message.timestampMs - other.timestampMs <= timeout(intervalMs) ? other : undefined;
        if (reference) value += 360 * Math.round((reference.value - value) / 360);
        angles[key] = { value, timestampMs: message.timestampMs };
      }
      const sample = { sessionId: message.sessionId, peerId: message.peerId, peerAddr: message.peerAddr, channelKey: key, timestampMs: message.timestampMs, value };
      if (last && gap) points.push({ ...sample, timestampMs: (last.timestampMs + message.timestampMs) / 2, value: NaN });
      points.push(sample);
    }
  }
  if (!Object.values(additions).some(points => points.length)) return previous;
  const samples = { ...current.samples };
  for (const [key, points] of Object.entries(additions)) if (points.length) samples[key] = (samples[key] ?? ChannelSampleBuffer.empty).append(points);
  const startedAtMs = previous?.startedAtMs ?? Math.min(...Object.values(additions).filter(points => points.length).map(points => points[0].timestampMs));
  return { startedAtMs, samples, angles, timing };
}
export function clearTuningTelemetry(telemetry: TuningTelemetry | undefined, peerId: string | null): TuningTelemetry {
  if (!peerId || !telemetry) return EMPTY_TUNING_TELEMETRY;
  const samples = Object.fromEntries(Object.entries(telemetry.samples).filter(([, samples]) => samples.at(0)?.peerId !== peerId));
  const groups = new Set(Object.keys(samples).map(key => key.slice(0, key.lastIndexOf('/')).replace(/\/[^/]+$/, '')));
  return { startedAtMs: telemetry.startedAtMs, samples, angles: Object.fromEntries(Object.entries(telemetry.angles).filter(([key]) => samples[key])),
    timing: Object.fromEntries(Object.entries(telemetry.timing).filter(([key]) => groups.has(key))) };
}
export function attitudeFeedback(telemetry: TuningTelemetry, source: TuningSource, metric: TuningMetric = 'rate', axis: TuningAxis = 0): AttitudeFeedback {
  const latest = (name: AttitudeFeedback) => {
    const sample = telemetry.samples[tuningChannelKey(source, name, metric, axis)]?.at(-1);
    return sample && Number.isFinite(sample.value) ? sample.timestampMs : -Infinity;
  };
  const euler = latest('ATTITUDE'), quaternion = latest('ATTITUDE_QUATERNION');
  return quaternion > euler + timeout(telemetry.timing[messageKey(source, 'ATTITUDE')]?.intervalMs) ? 'ATTITUDE_QUATERNION' : 'ATTITUDE';
}
