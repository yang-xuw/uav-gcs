import type { Vector3Tuple } from './spatialPlot';
import type { VehicleAddress } from './mavlink/vehicle';

export interface ActuatorElement { kind: 'motor' | 'servo'; index: number }

export interface VehicleModelLine {
  points: Vector3Tuple[];
  color: 'body' | 'accent';
}

/** Geometry is in metres and body FLU; servo IDs in a joint chain are one-based. */
export interface RotorJoint {
  servo: number;
  ratio: number;
  axis: Vector3Tuple;
  origin: Vector3Tuple;
}

export interface RotorGeometry {
  index: number;
  position: Vector3Tuple;
  direction: Vector3Tuple;
  km: number;
  joints: RotorJoint[];
}

export interface ActuatorGeometry {
  motors: RotorGeometry[];
  servoCount: number;
}

export interface ActuatorGeometrySnapshot {
  geometry: ActuatorGeometry;
  label: string;
  capturedAt: string;
  metadataHash: string | null;
  source?: VehicleAddress;
}
