import { Euler, Quaternion } from 'three';
import type { AttitudeReference, PositionReference, QuaternionTuple, Vector3Tuple, WorldFrame } from '../../../models/spatialPlot';
import type { FrameTrack } from './frames';

export function worldPosition(value: readonly number[], frame: WorldFrame, scale = 1): Vector3Tuple {
  return frame === 'ned' ? [value[1] * scale, value[0] * scale, -value[2] * scale]
    : [value[0] * scale, value[1] * scale, value[2] * scale];
}

export function positionScale(reference: PositionReference): number {
  return reference.unit === 'mm' ? 0.001 : reference.unit === 'cm' ? 0.01 : 1;
}

function quaternion(values: number[], reference: AttitudeReference): Quaternion | null {
  if (reference.kind === 'euler') {
    const scale = reference.unit === 'deg' ? Math.PI / 180 : 1;
    return new Quaternion().setFromEuler(new Euler(values[0] * scale, values[1] * scale, values[2] * scale, 'ZYX'));
  }
  const norm = Math.hypot(...values);
  return Number.isFinite(norm) && norm > 1e-12
    ? new Quaternion(values[1] / norm, values[2] / norm, values[3] / norm, values[0] / norm) : null;
}

export function samplePosition(track: FrameTrack | null, reference: PositionReference | null, time: number, live: boolean): Vector3Tuple | null {
  const range = track?.bracket(time, live);
  if (!track || !reference || !range) return null;
  const start = track.values(range.left);
  const end = track.values(range.right);
  return worldPosition(start.map((value, index) => value + (end[index] - value) * range.ratio), reference.frame, positionScale(reference));
}

export function sampleAttitude(track: FrameTrack | null, reference: AttitudeReference | null, time: number, live: boolean): QuaternionTuple | null {
  const range = track?.bracket(time, live);
  if (!track || !reference || !range) return null;
  const start = quaternion(track.values(range.left), reference);
  const end = quaternion(track.values(range.right), reference);
  if (!start || !end) return null;
  const result = start.slerp(end, range.ratio).normalize();
  if (reference.direction === 'world-to-body') result.conjugate();
  // Scene coordinates are East/North/Up. The visible airframe uses FRD body axes.
  if (reference.frame === 'ned') result.premultiply(new Quaternion(Math.SQRT1_2, Math.SQRT1_2, 0, 0));
  if (reference.bodyFrame === 'flu') result.multiply(new Quaternion(1, 0, 0, 0));
  return [result.w, result.x, result.y, result.z];
}
