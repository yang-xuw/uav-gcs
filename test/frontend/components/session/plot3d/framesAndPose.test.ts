import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { FrameTrack, FrameTrackBuilder, type ScalarPoint } from '@src/components/session/plot3d/frames';
import { sampleAttitude, samplePosition } from '@src/components/session/plot3d/pose';
import { SpatialDataBuilder } from '@src/components/session/plot3d/data';
import { inferAttitude, inferPosition } from '@src/components/session/plot3d/config';
import type { AttitudeReference, PositionReference } from '@src/models/spatialPlot';

const position: PositionReference = { messageName: 'position', x: 'x', y: 'y', z: 'z', frame: 'ned', unit: 'm' };
const attitude: AttitudeReference = { messageName: 'attitude', kind: 'euler', roll: 'r', pitch: 'p', yaw: 'h',
  frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world', unit: 'deg' };
const quaternion: AttitudeReference = { messageName: 'attitude', kind: 'quaternion', w: 'w', x: 'x', y: 'y', z: 'z',
  frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world' };
function series(points: number[][]) {
  const values: ScalarPoint[] = points.map(([time, value]) => ({ time, value }));
  return { identity: values, get length() { return values.length; },
    at: (index: number) => values[index], append: (time: number, value: number) => { values.push({ time, value }); } };
}
function track(times: number[], values: number[][]): FrameTrack {
  const result = new FrameTrack(values[0].length); times.forEach((t, index) => result.append(t, values[index])); return result;
}
function nose(value: ReturnType<typeof sampleAttitude>): number[] {
  expect(value).not.toBeNull();
  return new Vector3(1, 0, 0).applyQuaternion(new Quaternion(value![1], value![2], value![3], value![0])).toArray();
}
function near(actual: number[] | null, expected: number[]) {
  expect(actual).not.toBeNull(); expected.forEach((value, index) => expect(actual![index]).toBeCloseTo(value, 9));
}

describe('coherent spatial frames', () => {
  it('intersects timestamps rather than combining unrelated channel extrema', () => {
    const builder = new FrameTrackBuilder(3);
    const a = series([[0, 10], [1, 11], [2, 12], [2, 13], [3, 14]]);
    const b = series([[0, 20], [2, 22], [2, 23], [3, 24]]);
    const c = series([[0, 30], [1, 31], [2, 32], [2, 33]]);
    const result = builder.update([a, b, c]);
    expect(result.length).toBe(3);
    expect(result.values(1)).toEqual([12, 22, 32]);
    expect(result.values(result.indexAt(2))).toEqual([13, 23, 33]);
    const generation = result.generation;
    c.append(3, 34);
    expect(builder.update([a, b, c])).toBe(result);
    expect(result.generation).toBe(generation);
    expect(result.length).toBe(4);
    expect(result.values(3)).toEqual([14, 24, 34]);
    builder.update([a, b, c]);
    expect(result.length).toBe(4);
  });
  it('rebuilds after retention or replacement, and drops invalid frames', () => {
    const builder = new FrameTrackBuilder(3);
    const a = series([[0, 1], [1, 2]]), b = series([[0, 3], [1, 4]]), c = series([[0, 5], [1, 6]]);
    const result = builder.update([a, b, c]);
    const generation = result.generation;
    builder.update([series([[1, 2], [2, 3]]), series([[1, 4], [2, NaN]]), series([[1, 6], [2, 7]])]);
    expect(result.generation).toBe(generation + 1);
    expect(result.length).toBe(1);
    expect(result.time(0)).toBe(1);
    expect(result.values(0)).toEqual([2, 4, 6]);
    builder.update([series([[1, 20]]), series([[1, 40]]), series([[1, 60]])]);
    expect(result.values(0)).toEqual([20, 40, 60]);
  });
  it('uses independent position and attitude timelines and their union as the playback range', () => {
    const builder = new SpatialDataBuilder('test', false);
    const data = builder.update({ position, attitude }, new Map([
      ['x', series([[1, 0], [2, 10]])], ['y', series([[1, 0], [2, 20]])], ['z', series([[1, 0], [2, -4]])],
      ['r', series([[0, 0], [1.5, 0], [3, 0]])], ['p', series([[0, 0], [1.5, 0], [3, 0]])], ['h', series([[0, 0], [1.5, 45], [3, 90]])],
    ]));
    expect(data.range).toEqual({ min: 0, max: 3 });
    near(samplePosition(data.position, position, 1.5, false), [10, 5, 2]);
    near(nose(sampleAttitude(data.attitude, attitude, 1.5, false)), [Math.SQRT1_2, Math.SQRT1_2, 0]);
    expect(samplePosition(data.position, position, 0, false)).toBeNull();
  });
  it('does not interpolate across outages or extrapolate logs; live holds have an age limit', () => {
    const times = [0, 0.1, 0.2, 0.3, 4, 4.1];
    const data = track(times, times.map(time => [time, 0, 0]));
    expect(samplePosition(data, position, 2, false)).toBeNull();
    expect(samplePosition(data, position, 4.2, false)).toBeNull();
    near(samplePosition(data, position, 4.2, true), [0, 4.1, 0]);
    expect(samplePosition(data, position, 5, true)).toBeNull();
    expect(samplePosition(data, position, -0.1, true)).toBeNull();
  });
});

describe('spatial conventions and interpolation', () => {
  it('converts NED to ENU and honours position units', () => {
    const data = track([0], [[100, 200, -300]]);
    near(samplePosition(data, { ...position, unit: 'cm' }, 0, false), [2, 1, 3]);
    near(samplePosition(data, { ...position, frame: 'enu', unit: 'mm' }, 0, false), [0.1, 0.2, -0.3]);
  });
  it('maps PX4 forward to North at zero yaw and East at +90 degrees', () => {
    const data = track([0, 1], [[0, 0, 0], [0, 0, 90]]);
    near(nose(sampleAttitude(data, attitude, 0, false)), [0, 1, 0]);
    near(nose(sampleAttitude(data, attitude, 1, false)), [1, 0, 0]);
    near(nose(sampleAttitude(data, { ...attitude, direction: 'world-to-body' }, 1, false)), [-1, 0, 0]);
  });
  it('honours pitch, radians, FRD/FLU and normalizes Hamilton quaternions', () => {
    near(nose(sampleAttitude(track([0], [[0, Math.PI / 2, 0]]), { ...attitude, unit: 'rad' }, 0, false)), [0, 0, 1]);
    const q = sampleAttitude(track([0], [[2, 0, 0, 0]]), { ...quaternion, frame: 'enu', bodyFrame: 'flu' }, 0, false)!;
    near(new Vector3(0, 0, 1).applyQuaternion(new Quaternion(q[1], q[2], q[3], q[0])).toArray(), [0, 0, -1]);
    expect(sampleAttitude(track([0], [[0, 0, 0, 0]]), quaternion, 0, false)).toBeNull();
  });
  it('takes the short arc across Euler wrap and quaternion sign changes', () => {
    near(nose(sampleAttitude(track([0, 1], [[0, 0, 179], [0, 0, -179]]), attitude, 0.5, false)), [0, -1, 0]);
    near(nose(sampleAttitude(track([0, 1], [[1, 0, 0, 0], [-1, 0, 0, 0]]), quaternion, 0.5, false)), [0, 1, 0]);
  });
  it('recognizes zero-based array fields, while leaving unknown mappings empty', () => {
    const message = (names: string[]) => ({ messageName: 'm', displayName: 'm', fields: names.map(name => ({ fieldKey: name, displayName: name, channelKey: `m.${name}` })) });
    expect(inferAttitude(message(['q[0]', 'q[1]', 'q[2]', 'q[3]']))).toMatchObject({ kind: 'quaternion', w: 'm.q[0]', z: 'm.q[3]' });
    expect(inferAttitude(message(['roll_deg', 'pitch_deg', 'yaw_deg']))).toMatchObject({ kind: 'euler', unit: 'deg' });
    expect(inferPosition(message(['pos[0]', 'pos[1]', 'pos[2]']))).toMatchObject({ x: 'm.pos[0]', z: 'm.pos[2]' });
    expect(inferPosition(message(['voltage']))).toMatchObject({ x: '', y: '', z: '' });
  });
});
