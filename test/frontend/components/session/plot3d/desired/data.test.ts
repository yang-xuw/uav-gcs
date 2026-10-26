import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import type { DesiredPoseReferences, DesiredPositionReference } from '@src/models/spatialPlot';
import { DesiredDataBuilder, DesiredTrack, sampleDesired } from '@src/components/session/plot3d/desired/data';
import { desiredMetadata, desiredReferenceKeys } from '@src/components/session/plot3d/desired/config';
import { inferAttitude, inferPosition } from '@src/components/session/plot3d/config';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { fromSamples, type ScalarSeries } from '@src/components/session/plot3d/frames';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { tuningTelemetryChannels, tuningTelemetrySamples } from '../../../../fixtures/tuningTelemetry.generated';

const position: DesiredPositionReference = { messageName: 'target', x: 'x', y: 'y', z: 'z', frame: 'ned', unit: 'm', clock: 'clock',
  validity: { kind: 'mavlink-position', mask: 'mask', frame: 'frame' } };
function series(times: number[], values: number[]): ScalarSeries {
  return { identity: values, length: values.length, at: index => index < values.length ? { time: times[index], value: values[index] } : undefined };
}
function records(times: number[], overrides: Partial<Record<'x' | 'y' | 'z' | 'clock' | 'mask' | 'frame', number[]>> = {}) {
  const defaults = { x: times.map(() => 1), y: times.map(() => 2), z: times.map(() => -3), clock: times.map(time => time * 1000), mask: times.map(() => 0), frame: times.map(() => 1) };
  return new Map(Object.entries({ ...defaults, ...overrides }).map(([key, values]) => [key, series(times, values)]));
}
const near = (actual: number[], expected: number[]) => expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 8));

it('consumes native validity channels and respects ATTITUDE_IGNORE and partial position targets', () => {
  const messages = buildMessageOptions(tuningTelemetryChannels, {});
  const named = (name: string) => messages.find(message => message.messageName === name)!;
  const config = { position: { ...inferPosition(named('POSITION_TARGET_LOCAL_NED')), ...desiredMetadata(named('POSITION_TARGET_LOCAL_NED'), 'position') },
    attitude: { ...inferAttitude(named('ATTITUDE_TARGET')), ...desiredMetadata(named('ATTITUDE_TARGET'), 'attitude') } };
  const sources = new Map([...new Set(tuningTelemetrySamples.map(sample => sample.channelKey))].map(key => [key,
    fromSamples(ChannelSampleBuffer.from(tuningTelemetrySamples.filter(sample => sample.channelKey === key)), 0)]));
  const data = new DesiredDataBuilder(config).update(sources);
  expect(sampleDesired(config, data, 100.002).attitude).not.toBeNull();
  expect(sampleDesired(config, data, 100.005).attitude).toBeNull();
  expect(sampleDesired(config, data, 100.004).position).toBeNull(); // Y is ignored on the wire.
  expect(desiredReferenceKeys(config.position)).toContain('mavlink.POSITION_TARGET_LOCAL_NED.coordinate_frame');
});

it('holds the previous command without interpolating jumps or using future setpoints', () => {
  const config: DesiredPoseReferences = { position, attitude: null };
  const data = new DesiredDataBuilder(config).update(records([0, 1, 2], { x: [1, 9, 10] }));
  expect(sampleDesired(config, data, -.1).position).toBeNull();
  near(sampleDesired(config, data, .9).position!, [2, 1, 3]);
  near(sampleDesired(config, data, 1).position!, [2, 9, 3]);
  near(sampleDesired(config, data, .2).position!, [2, 1, 3]); // Scrub backward.
});

it('invalidates immediately on ignored axes, missing components and unsupported relative/body frames', () => {
  const times = [0, .1, .2, .3, .4, .5];
  const sources = records(times, { mask: [0, 1, 0, 0, 0, 0], frame: [1, 1, 7, 1, 1, 1] });
  sources.set('x', series([0, .1, .2, .4, .5], [1, 1, 1, NaN, 2]));
  const track = new DesiredTrack(position).update(sources);
  expect(track.sample(0)).toEqual([1, 2, -3]);
  for (const time of [.1, .2, .3, .4]) expect(track.sample(time)).toBeNull();
  expect(track.sample(.5)).toEqual([2, 2, -3]);
  expect(track.track.length).toBe(6);
});

it('freezes repeated device clocks, expires against wall time and resumes after clock rollover', () => {
  const times = [0, .1, .2, .3, .4, .5, .6, .7];
  const track = new DesiredTrack(position).update(records(times, { clock: [4294967295, 4294967295, 4294967295, 4294967295, 4294967295, 4294967295, 4294967295, 1], x: [1, 9, 9, 9, 9, 9, 9, 2] }));
  expect(track.sample(.1)).toEqual([1, 2, -3]);
  expect(track.sample(.6)).toBeNull();
  expect(track.sample(.7)).toEqual([2, 2, -3]);
  expect(track.sample(.7, 2)).toBeNull();
  expect(track.sample(.1)).toEqual([1, 2, -3]);
});

it('repairs late components and rebuilds after retention instead of combining old and new frames', () => {
  const times = [0, .1];
  const sources = records(times);
  sources.set('x', series([0], [1]));
  const track = new DesiredTrack(position).update(sources);
  expect(track.sample(.1)).toBeNull();
  sources.set('x', series(times, [1, 3]));
  track.update(sources); expect(track.sample(.1)).toEqual([3, 2, -3]);
  const generation = track.track.generation;
  track.update(records([.1, .2], { x: [3, 4] }));
  expect(track.track.generation).toBeGreaterThan(generation);
  expect(track.sample(0)).toBeNull(); expect(track.sample(.2)).toEqual([4, 2, -3]);
});

it('supports generic Euler/quaternion logs and independent desired position/attitude timelines', () => {
  const attitude = { messageName: 'sp', kind: 'euler' as const, roll: 'r', pitch: 'p', yaw: 'h', unit: 'deg' as const,
    frame: 'ned' as const, bodyFrame: 'frd' as const, direction: 'body-to-world' as const };
  const config: DesiredPoseReferences = { position: { ...position, validity: undefined, clock: undefined }, attitude };
  const sources = records([0, 1, 2]);
  for (const [key, values] of Object.entries({ r: [0, 0], p: [0, 0], h: [0, 90] })) sources.set(key, series([.5, 1.5], values));
  const data = new DesiredDataBuilder(config).update(sources);
  expect(data.range).toEqual({ min: 0, max: 2 });
  expect(sampleDesired(config, data, 0).attitude).toBeNull();
  const q = sampleDesired(config, data, 1.6).attitude!;
  near(new Vector3(1, 0, 0).applyQuaternion(new Quaternion(q[1], q[2], q[3], q[0])).toArray(), [1, 0, 0]);
});
