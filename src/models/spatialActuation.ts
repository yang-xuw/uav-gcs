import type { ActuatorGeometrySnapshot } from './actuatorGeometry';
import type { BodyFrame } from './spatialPlot';

export interface CommandReference {
  enabled: boolean;
  messageName: string;
  clock: string;
}

export interface VectorCommandReference extends CommandReference {
  fields: [string, string, string];
  bodyFrame: BodyFrame;
  scale: number;
}

export interface MotorCommandReference extends CommandReference {
  fields: string[];
  count: string;
  unitField: string;
  unit: 'normalized' | 'rpm';
  scale: number;
}

export interface ServoCommandReference extends CommandReference {
  fields: string[];
  count: string;
  unit: 'rad' | 'deg';
}

export interface SpatialActuationConfig {
  thrust: VectorCommandReference | null;
  torque: VectorCommandReference | null;
  motors: MotorCommandReference | null;
  servos: ServoCommandReference | null;
  model: 'generic' | 'actuator';
  defaultModelId?: string;
  geometry: ActuatorGeometrySnapshot | null;
}
