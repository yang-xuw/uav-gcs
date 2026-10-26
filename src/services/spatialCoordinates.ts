import { Euler, Quaternion } from 'three';
import type { AttitudeReference, BodyFrame, Vector3Tuple, WorldFrame } from '../models/spatialPlot';

// Three.js takes XYZW. These rotations change bases, not the measured attitude.
const nedToEnu = new Quaternion(Math.SQRT1_2, Math.SQRT1_2, 0, 0);
const fluToFrd = new Quaternion(1, 0, 0, 0);

export function positionToScene(value: readonly number[], frame: WorldFrame, scale = 1): Vector3Tuple {
  return frame === 'ned' ? [value[1] * scale, value[0] * scale, -value[2] * scale]
    : [value[0] * scale, value[1] * scale, value[2] * scale];
}

/** Model geometry and all body-vector overlays use FLU, independent of source conventions. */
export function vectorToModelBody(value: readonly number[], frame: BodyFrame): Vector3Tuple {
  return frame === 'frd' ? [value[0], -value[1], -value[2]] : [value[0], value[1], value[2]];
}

/** Returns the rotation from model FLU to scene ENU. Input quaternions use Hamilton WXYZ. */
export function attitudeToScene(values: readonly number[], reference: AttitudeReference): Quaternion | null {
  if (values.length !== (reference.kind === 'euler' ? 3 : 4) || !values.every(Number.isFinite)) return null;
  let result: Quaternion;
  if (reference.kind === 'euler') {
    const scale = reference.unit === 'deg' ? Math.PI / 180 : 1;
    // Intrinsic ZYX: R = Rz(yaw) Ry(pitch) Rx(roll), with right-handed positive angles.
    result = new Quaternion().setFromEuler(new Euler(values[0] * scale, values[1] * scale, values[2] * scale, 'ZYX'));
  } else {
    const norm = Math.hypot(...values);
    if (!Number.isFinite(norm) || norm <= 1e-12) return null;
    result = new Quaternion(values[1] / norm, values[2] / norm, values[3] / norm, values[0] / norm);
  }
  if (reference.direction === 'world-to-body') result.conjugate();
  // R_scene,model = C_scene,world · R_world,body · C_body,model.
  if (reference.frame === 'ned') result.premultiply(nedToEnu);
  if (reference.bodyFrame === 'frd') result.multiply(fluToFrd);
  return result.normalize();
}
