import type { DefaultVehicleModel } from '../vehicleModel';
import { quadrotor } from './quadrotor';

export const DEFAULT_VEHICLE_MODEL_ID = quadrotor.id;
export const defaultVehicleModels: readonly DefaultVehicleModel[] = [quadrotor];
const byId = new Map(defaultVehicleModels.map(model => [model.id, model]));

export function findDefaultVehicleModel(id: string): DefaultVehicleModel | undefined {
  return byId.get(id);
}

export function resolveDefaultVehicleModel(id?: string): DefaultVehicleModel {
  return byId.get(id ?? DEFAULT_VEHICLE_MODEL_ID) ?? quadrotor;
}
