import type { ActuatorGeometry } from '../models/actuatorGeometry';
import type { SpatialActuationConfig } from '../models/spatialActuation';
import type { Vector3Tuple } from '../models/spatialPlot';
import { array, between, boolean, count, nullable, number, object, oneOf, optional, text, type Reader } from './archiveValidation';
import { actuatorGeometryIssue } from './actuatorGeometry';

function limitedArray<T>(read: Reader<T>, max: number): Reader<T[]> {
  return (value, path) => {
    if (!Array.isArray(value) || value.length > max) throw new Error(`Invalid archive ${path}: expected at most ${max} entries`);
    return array(read)(value, path);
  };
}
const tuple = <T>(read: Reader<T>): Reader<[T, T, T]> => (value, path) => {
  const fields = limitedArray(read, 3)(value, path);
  if (fields.length !== 3) throw new Error(`Invalid archive ${path}: expected three components`);
  return [fields[0], fields[1], fields[2]];
};
const vector: Reader<Vector3Tuple> = tuple(number);
const index = (maximum: number): Reader<number> => (value, path) => between(0, maximum)(count(value, path), path);
const geometryShape = object({
  servoCount: index(16),
  motors: limitedArray(object({
    index: index(15), position: vector, direction: vector, km: number,
    joints: limitedArray(object({ servo: index(16), ratio: number, axis: vector, origin: vector }), 16),
  }), 16),
});
const geometry: Reader<ActuatorGeometry> = (value, path) => {
  const result = geometryShape(value, path);
  const issue = actuatorGeometryIssue(result);
  if (issue) throw new Error(`Invalid archive ${path}: ${issue}`);
  return result;
};
const reference = { enabled: boolean, messageName: text, clock: text };
const vectorReference = nullable(object({ ...reference, fields: tuple(text), bodyFrame: oneOf('frd', 'flu'), scale: between(.001, 100) }));

export const spatialActuationSchema: Reader<SpatialActuationConfig> = object({
  thrust: vectorReference, torque: vectorReference,
  motors: nullable(object({ ...reference, fields: limitedArray(text, 16), count: text, unitField: text, unit: oneOf('normalized', 'rpm'), scale: between(.001, 100) })),
  servos: nullable(object({ ...reference, fields: limitedArray(text, 16), count: text, unit: oneOf('rad', 'deg') })),
  model: oneOf('generic', 'actuator'),
  defaultModelId: optional(text),
  geometry: nullable(object({
    geometry, label: text, capturedAt: text, metadataHash: nullable(text),
    source: optional(object({ systemId: index(255), componentId: index(255), peerId: optional(text), peerAddr: optional(text) })),
  })),
});
