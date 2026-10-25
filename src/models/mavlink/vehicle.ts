export type VehicleFamily = 'generic' | 'px4' | 'hammer';
export type HammerFeature = 'actuator' | 'radio' | 'tuning';
export type VehicleFeature = 'parameters' | 'logs' | 'shell' | HammerFeature;

export interface VehicleAddress {
  systemId: number;
  componentId: number;
  peerId?: string;
  peerAddr?: string;
}

/** Confirmed extension support, retained until this connection is replaced. */
export interface HammerDeviceCapabilities extends VehicleAddress {
  features: HammerFeature[];
}
