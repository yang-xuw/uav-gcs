import type { SpatialActuationConfig } from './spatialActuation';

export type WorldFrame = 'ned' | 'enu';
export type BodyFrame = 'frd' | 'flu';
export type RotationDirection = 'body-to-world' | 'world-to-body';
export type Vector3Tuple = [number, number, number];
export type QuaternionTuple = [number, number, number, number]; // w, x, y, z

export interface PositionReference {
  messageName: string;
  x: string;
  y: string;
  z: string;
  frame: WorldFrame;
  unit: 'm' | 'cm' | 'mm';
}

interface AttitudeReferenceBase {
  messageName: string;
  frame: WorldFrame;
  bodyFrame: BodyFrame;
  direction: RotationDirection;
}

export type AttitudeReference = AttitudeReferenceBase & (
  | { kind: 'euler'; roll: string; pitch: string; yaw: string; unit: 'rad' | 'deg' }
  | { kind: 'quaternion'; w: string; x: string; y: string; z: string }
);

export interface SpatialCameraState {
  position: Vector3Tuple;
  target: Vector3Tuple;
}

export interface DesiredReferenceTiming {
  clock?: string;
  validity?: { kind: 'mavlink-position'; mask: string; frame: string }
    | { kind: 'mavlink-attitude'; mask: string };
}

export type DesiredPositionReference = PositionReference & DesiredReferenceTiming;
export type DesiredAttitudeReference = AttitudeReference & DesiredReferenceTiming;
export interface DesiredPoseReferences {
  position: DesiredPositionReference | null;
  attitude: DesiredAttitudeReference | null;
}

export interface SpatialPlotConfig {
  position: PositionReference | null;
  attitude: AttitudeReference | null;
  timeSeconds: number | null;
  speed: number;
  followLive: boolean;
  camera: SpatialCameraState | null;
  actuation?: SpatialActuationConfig;
  desired?: DesiredPoseReferences;
}

export type SpatialBindings = Pick<SpatialPlotConfig, 'position' | 'attitude'>;
