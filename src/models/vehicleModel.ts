import type { ActuatorGeometry, VehicleModelLine } from './actuatorGeometry';

/** Default models are illustrations, in FLU. The renderer fits their XY footprint to referenceSizeMeters. */
export interface DefaultVehicleModel {
  id: string;
  name: string;
  referenceSizeMeters: number;
  geometry: ActuatorGeometry;
  bodyLines?: VehicleModelLine[];
}
