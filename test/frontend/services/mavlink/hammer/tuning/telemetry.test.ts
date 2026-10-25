import type { ControlMetric } from '@src/models/mavlink/telemetry';
import { expect, it } from 'vitest';
import { appendTuningTelemetry, attitudeFeedback, clearTuningTelemetry, responseSeriesTimeout, tuningChannelKey } from '@src/services/mavlink/hammer/tuning/telemetry';
import type { DecodedMessage } from '@src/models/session';
import type { TuningAxis, TuningTelemetry } from '@src/models/mavlink/hammer/tuningTelemetry';
import { tuningTelemetryMessages } from '../../../../fixtures/tuningTelemetry.generated';

const source = { systemId: 2, componentId: 1 };
const fixture = (name: string) => structuredClone(tuningTelemetryMessages.find(message => message.messageName === name)!);
function change(message: DecodedMessage, values: Record<string, number | string>): DecodedMessage {
  return { ...message, fields: message.fields.map(field => Object.hasOwn(values, field.key) ? typeof values[field.key] === 'number'
    ? { kind: 'number', key: field.key, value: values[field.key] as number } : { kind: 'string', key: field.key, value: values[field.key] as string } : field) };
}
const series = (data: TuningTelemetry, message: string, metric: ControlMetric, axis: TuningAxis = 0, device = source) => data.samples[tuningChannelKey(device, message, metric, axis)];
const last = (data: TuningTelemetry, message: string, metric: ControlMetric, axis: TuningAxis = 0) => series(data, message, metric, axis).at(-1)!.value;

it('consumes actual wire-decoded enum masks and scalar quaternion fields', () => {
  const result = appendTuningTelemetry(undefined, tuningTelemetryMessages)!;
  expect(last(result, 'ATTITUDE', 'attitude')).toBeCloseTo(.1 * 180 / Math.PI, 5);
  expect(last(result, 'ATTITUDE', 'attitude', 1)).toBeCloseTo(.2 * 180 / Math.PI, 5);
  expect(last(result, 'ATTITUDE', 'rate', 2)).toBeCloseTo(-.5 * 180 / Math.PI, 5);
  expect(last(result, 'ATTITUDE_QUATERNION', 'attitude')).toBe(0);
  expect(last(result, 'LOCAL_POSITION_NED', 'position', 2)).toBe(-3);
  expect(last(result, 'POSITION_TARGET_LOCAL_NED', 'position')).toBe(1.5);
  expect(last(result, 'POSITION_TARGET_LOCAL_NED', 'position', 1)).toBeNaN();
  expect(last(result, 'POSITION_TARGET_LOCAL_NED', 'velocity', 2)).toBeNaN();
  expect(last(result, 'ATTITUDE_TARGET', 'attitude')).toBeNaN();
  expect(last(result, 'ATTITUDE_TARGET', 'rate', 1)).toBeNaN();
  expect(series(result, 'ATTITUDE_TARGET', 'rate').length).toBe(2);
});
it('normalizes WXYZ targets, accepts q and -q, and ignores display-only quaternion offsets', () => {
  const target = change(fixture('ATTITUDE_TARGET'), { q_0: Math.cos(Math.PI / 8) * 2, q_3: Math.sin(Math.PI / 8) * 2, type_mask: 0 });
  let data = appendTuningTelemetry(undefined, [target])!;
  expect(last(data, 'ATTITUDE_TARGET', 'attitude', 2)).toBeCloseTo(-45, 8);
  data = appendTuningTelemetry(data, [change({ ...target, timestampMs: target.timestampMs + 10 }, { q_0: -Math.cos(Math.PI / 8), q_3: -Math.sin(Math.PI / 8) })])!;
  expect(last(data, 'ATTITUDE_TARGET', 'attitude', 2)).toBeCloseTo(-45, 8);
  const measured = change(fixture('ATTITUDE_QUATERNION'), { repr_offset_q_0: 0, repr_offset_q_2: 1 });
  expect(last(appendTuningTelemetry(undefined, [measured])!, 'ATTITUDE_QUATERNION', 'attitude', 1)).toBe(0);
});
it('keeps valid zero values but gaps ignored dimensions, missing masks and invalid quaternions', () => {
  const base = fixture('ATTITUDE_TARGET');
  let data = appendTuningTelemetry(undefined, [change(base, { type_mask: 0, body_roll_rate: 0, body_pitch_rate: 0 })])!;
  expect(last(data, 'ATTITUDE_TARGET', 'rate')).toBe(0);
  data = appendTuningTelemetry(data, [change({ ...base, timestampMs: base.timestampMs + 1 }, { type_mask: 1, q_0: 0, q_1: 0, q_2: 0, q_3: 0 })])!;
  expect(last(data, 'ATTITUDE_TARGET', 'rate')).toBeNaN(); expect(last(data, 'ATTITUDE_TARGET', 'attitude')).toBeNaN();
  const missing = { ...base, fields: base.fields.filter(field => field.key !== 'type_mask') };
  expect(last(appendTuningTelemetry(undefined, [missing])!, 'ATTITUDE_TARGET', 'rate')).toBeNaN();
});
it('refuses to overlay body/offset-frame targets on absolute NED position and velocity', () => {
  const base = fixture('POSITION_TARGET_LOCAL_NED');
  for (const frame of ['MAV_FRAME_BODY_NED', 'MAV_FRAME_BODY_OFFSET_NED', 'MAV_FRAME_LOCAL_OFFSET_NED', 8, 9, 7]) {
    const data = appendTuningTelemetry(undefined, [change(base, { coordinate_frame: frame, type_mask: 0 })])!;
    expect(last(data, 'POSITION_TARGET_LOCAL_NED', 'position')).toBeNaN(); expect(last(data, 'POSITION_TARGET_LOCAL_NED', 'velocity')).toBeNaN();
  }
  const ned = appendTuningTelemetry(undefined, [change(base, { coordinate_frame: 1, type_mask: '0x2 | 32' })])!;
  expect(last(ned, base.messageName, 'position')).toBe(1.5); expect(last(ned, base.messageName, 'position', 1)).toBeNaN();
});
it('keeps separate histories for each peer, system and component', () => {
  const message = fixture('ATTITUDE');
  const peers = [message, { ...message, peerId: 'peer-a' }, { ...message, meta: { ...message.meta, systemId: 3 } }, { ...message, meta: { ...message.meta, componentId: 2 } }];
  const data = appendTuningTelemetry(undefined, peers)!;
  expect(Object.keys(data.samples)).toHaveLength(24);
  expect(series(data, 'ATTITUDE', 'rate').length).toBe(1);
  const cleared = clearTuningTelemetry(data, 'peer-a');
  expect(Object.keys(cleared.samples)).toHaveLength(18); expect(clearTuningTelemetry(cleared, null).samples).toEqual({});
});
it('unwraps angle boundaries using a common branch and inserts gaps after telemetry interruptions', () => {
  const feedback = change(fixture('ATTITUDE'), { yaw: 179 * Math.PI / 180 });
  const target = change(fixture('ATTITUDE_TARGET'), { q_0: Math.cos(-179 * Math.PI / 360), q_3: Math.sin(-179 * Math.PI / 360) });
  let data = appendTuningTelemetry(undefined, [feedback, target])!;
  expect(last(data, 'ATTITUDE_TARGET', 'attitude', 2)).toBeCloseTo(-181, 6);
  data = appendTuningTelemetry(data, [change({ ...feedback, timestampMs: feedback.timestampMs + 20 }, { yaw: -178 * Math.PI / 180 })])!;
  expect(last(data, 'ATTITUDE', 'attitude', 2)).toBeCloseTo(-182, 6);
  data = appendTuningTelemetry(data, [{ ...feedback, timestampMs: feedback.timestampMs + 3000 }])!;
  expect(series(data, 'ATTITUDE', 'attitude').at(-2)!.value).toBeNaN();
});
it('appends every decoded frame, reuses unrelated buffers and falls back when Euler telemetry stops', () => {
  const attitude = fixture('ATTITUDE');
  const batch = Array.from({ length: 200 }, (_, i) => ({ ...attitude, timestampMs: attitude.timestampMs + i * 10 }));
  const first = appendTuningTelemetry(undefined, batch)!;
  expect(series(first, 'ATTITUDE', 'rate').length).toBe(200);
  const next = appendTuningTelemetry(first, [{ ...fixture('ATTITUDE_TARGET'), timestampMs: attitude.timestampMs + 1990 }])!;
  expect(series(next, 'ATTITUDE', 'rate')).toBe(series(first, 'ATTITUDE', 'rate'));
  expect(appendTuningTelemetry(next, [{ ...attitude, messageName: 'HEARTBEAT' }])).toBe(next);
  expect(attitudeFeedback(next, source)).toBe('ATTITUDE');
  const quaternion = appendTuningTelemetry(next, [{ ...fixture('ATTITUDE_QUATERNION'), timestampMs: attitude.timestampMs + 4000 }])!;
  expect(attitudeFeedback(quaternion, source)).toBe('ATTITUDE_QUATERNION');
});

it('learns slow telemetry intervals without breaking every one-Hz segment', () => {
  const message = fixture('ATTITUDE');
  const data = appendTuningTelemetry(undefined, [0, 1020, 2010, 3025].map(delta => ({ ...message, timestampMs: message.timestampMs + delta })))!;
  expect([...series(data, 'ATTITUDE', 'rate')].every(sample => Number.isFinite(sample.value))).toBe(true);
  expect(responseSeriesTimeout(data, tuningChannelKey(source, 'ATTITUDE', 'rate', 0))).toBeGreaterThan(2900);
  const resumed = appendTuningTelemetry(data, [{ ...message, timestampMs: message.timestampMs + 10000 }])!;
  expect(series(resumed, 'ATTITUDE', 'rate').at(-2)?.value).toBeNaN();
});

it('keeps a stable relative-time origin, including when the first receive timestamp is zero', () => {
  const message = fixture('ATTITUDE');
  const first = appendTuningTelemetry(undefined, [{ ...message, timestampMs: 0 }])!;
  const next = appendTuningTelemetry(first, [{ ...message, timestampMs: 20 }])!;
  expect(first.startedAtMs).toBe(0);
  expect(next.startedAtMs).toBe(0);
  const cleared = clearTuningTelemetry(next, null);
  expect(appendTuningTelemetry(cleared, [{ ...message, timestampMs: 5000 }])!.startedAtMs).toBe(5000);
});
