import { expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { attitudeToScene, positionToScene, vectorToModelBody } from '@src/services/spatialCoordinates';
import type { AttitudeReference, Vector3Tuple } from '@src/models/spatialPlot';

const base: AttitudeReference = { messageName: 'attitude', kind: 'euler', roll: 'r', pitch: 'p', yaw: 'y',
  unit: 'deg', frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world' };
const directions: Vector3Tuple[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]; // Model forward, left, up.
const near = (actual: number[], expected: number[]) => expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 10));
function basis(q: Quaternion): number[][] { return directions.map(axis => new Vector3(...axis).applyQuaternion(q).toArray()); }

it.each([
  { rpy: [0, 0, 0], axes: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]] },
  { rpy: [90, 0, 0], axes: [[0, 1, 0], [0, 0, 1], [1, 0, 0]] },
  { rpy: [-90, 0, 0], axes: [[0, 1, 0], [0, 0, -1], [-1, 0, 0]] },
  { rpy: [0, 90, 0], axes: [[0, 0, 1], [-1, 0, 0], [0, -1, 0]] },
  { rpy: [0, -90, 0], axes: [[0, 0, -1], [-1, 0, 0], [0, 1, 0]] },
  { rpy: [0, 0, 90], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
  { rpy: [0, 0, -90], axes: [[-1, 0, 0], [0, -1, 0], [0, 0, 1]] },
])('maps MAVLink $rpy to the expected forward/left/up directions', ({ rpy, axes }) => {
  basis(attitudeToScene(rpy, base)!).forEach((axis, index) => near(axis, axes[index]));
});

// Independent direction-cosine matrix, rather than comparing two Three.js Euler constructors.
function rotate(vector: Vector3Tuple, [roll, pitch, yaw]: number[], inverse: boolean): Vector3Tuple {
  const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const rows = [[cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
    [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr], [-sp, cp * sr, cp * cr]];
  return [0, 1, 2].map(row => vector.reduce((sum, value, column) => sum + value * (inverse ? rows[column][row] : rows[row][column]), 0)) as Vector3Tuple;
}

for (const frame of ['ned', 'enu'] as const) for (const bodyFrame of ['frd', 'flu'] as const) for (const direction of ['body-to-world', 'world-to-body'] as const) {
  it(`agrees with a noncommuting matrix rotation for ${frame}/${bodyFrame}/${direction}`, () => {
    const rpy = [.37, -.61, 1.23];
    const reference = { ...base, frame, bodyFrame, direction, unit: 'rad' as const };
    const q = attitudeToScene(rpy, reference)!;
    basis(q).forEach((actual, index) => {
      const axis = directions[index];
      const sourceBody: Vector3Tuple = bodyFrame === 'frd' ? [axis[0], -axis[1], -axis[2]] : axis;
      const world = rotate(sourceBody, rpy, direction === 'world-to-body');
      const expected = frame === 'ned' ? [world[1], world[0], -world[2]] : world;
      near(actual, expected);
    });
    const [roll, pitch, yaw] = rpy.map(value => value / 2);
    const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
    const wxyz = [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy,
      cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy];
    const quaternion: AttitudeReference = { ...reference, kind: 'quaternion', w: 'w', x: 'x', y: 'y', z: 'z' };
    for (const scale of [1, -1, 3]) {
      const actual = attitudeToScene(wxyz.map(value => value * scale), quaternion)!;
      basis(actual).forEach((axis, index) => near(axis, basis(q)[index]));
    }
    const [forward, left, up] = basis(q).map(axis => new Vector3(...axis));
    near(forward.cross(left).toArray(), up.toArray());
  });
}

it('keeps NED positions and FRD force/torque vectors consistent with an ENU/FLU model', () => {
  near(positionToScene([200, 300, -400], 'ned', .01), [3, 2, 4]);
  near(positionToScene([2, 3, 4], 'enu'), [2, 3, 4]);
  near(vectorToModelBody([1, 2, -3], 'frd'), [1, -2, 3]);
  const attitude = attitudeToScene([0, 0, 90], base)!;
  const thrust = vectorToModelBody([0, 0, -.7], 'frd');
  near(new Vector3(...thrust).applyQuaternion(attitude).toArray(), [0, 0, .7]);
  const torque = vectorToModelBody([0, 0, 1], 'frd');
  near(new Vector3(...torque).applyQuaternion(attitude).toArray(), [0, 0, -1]);
});

it('rejects incomplete, nonfinite and zero-norm attitudes', () => {
  const quaternion: AttitudeReference = { ...base, kind: 'quaternion', w: 'w', x: 'x', y: 'y', z: 'z' };
  for (const input of [[0, 0, 0, 0], [1, 0, 0], [1, NaN, 0, 0], [Infinity, 0, 0, 0]]) expect(attitudeToScene(input, quaternion)).toBeNull();
  expect(attitudeToScene([0, Infinity, 0], base)).toBeNull();
});
