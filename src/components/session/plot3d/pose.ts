import type { AttitudeReference, PositionReference, QuaternionTuple, Vector3Tuple } from '../../../models/spatialPlot';
import { attitudeToScene, positionToScene } from '../../../services/spatialCoordinates';
import type { FrameTrack } from './frames';

export function positionScale(reference: PositionReference): number {
  return reference.unit === 'mm' ? 0.001 : reference.unit === 'cm' ? 0.01 : 1;
}

export function samplePosition(track: FrameTrack | null, reference: PositionReference | null, time: number, live: boolean): Vector3Tuple | null {
  const range = track?.bracket(time, live);
  if (!track || !reference || !range) return null;
  const start = track.values(range.left);
  const end = track.values(range.right);
  return positionToScene(start.map((value, index) => value + (end[index] - value) * range.ratio), reference.frame, positionScale(reference));
}

/** Hamilton WXYZ rotation from the shared model's FLU axes to the scene's ENU axes. */
export function sampleAttitude(track: FrameTrack | null, reference: AttitudeReference | null, time: number, live: boolean): QuaternionTuple | null {
  const range = track?.bracket(time, live);
  if (!track || !reference || !range) return null;
  const start = attitudeToScene(track.values(range.left), reference);
  const end = attitudeToScene(track.values(range.right), reference);
  if (!start || !end) return null;
  const result = start.slerp(end, range.ratio).normalize();
  return [result.w, result.x, result.y, result.z];
}
