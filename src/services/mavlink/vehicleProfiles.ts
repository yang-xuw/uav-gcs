import type { HammerDeviceCapabilities, VehicleAddress, VehicleFamily, VehicleFeature } from '../../models/mavlink/vehicle';
import { parameterSourceKey } from '../../models/parameters';
import type { MavlinkParameterValue } from '../../models/session';
import type { MavlinkHeartbeatSummary, MavlinkSourceStats } from '../../store/session/mavlinkStats';
import { isPx4Autopilot } from './px4/profile';

export interface VehicleTarget extends VehicleAddress {
  key: string;
  family: VehicleFamily;
  label: string;
  heartbeat?: MavlinkHeartbeatSummary;
  features: readonly VehicleFeature[];
}

export function vehicleTargets(
  sources: Record<string, MavlinkSourceStats>,
  params: Record<string, MavlinkParameterValue>,
  hammer: Record<string, HammerDeviceCapabilities>,
  peerId: string | null,
): VehicleTarget[] {
  const addresses = new Map<string, VehicleAddress>();
  const ignored = new Set<string>();
  for (const source of Object.values(sources)) {
    if (source.heartbeat?.vehicleType === 'MAV_TYPE_GCS' || source.heartbeat?.vehicleType === '6') {
      ignored.add(parameterSourceKey(source));
    } else if (source.heartbeat) addresses.set(parameterSourceKey(source), source);
  }
  for (const address of [...Object.values(params), ...Object.values(hammer)]) {
    addresses.set(parameterSourceKey(address), address);
  }
  return [...addresses.entries()].filter(([key, source]) => !ignored.has(key) && source.systemId > 0 && source.componentId > 0
    && (!peerId || source.peerId === peerId)).map(([key, address]) => {
    const heartbeat = sources[key]?.heartbeat;
    const family: VehicleFamily = hammer[key] ? 'hammer' : isPx4Autopilot(heartbeat?.autopilot) ? 'px4' : 'generic';
    const features: VehicleFeature[] = ['parameters', 'logs'];
    if (family === 'px4') features.push('shell');
    if (family === 'hammer') features.push(...hammer[key].features);
    return {
      key, systemId: address.systemId, componentId: address.componentId,
      peerId: address.peerId, peerAddr: address.peerAddr, heartbeat, family, features,
      label: `${family === 'px4' ? 'PX4 · ' : family === 'hammer' ? 'Hammer · ' : ''}${address.systemId}/${address.componentId}${address.peerAddr ? ` · ${address.peerAddr}` : ''}`,
    };
  }).sort((a, b) => (a.peerId ?? '').localeCompare(b.peerId ?? '') || a.systemId - b.systemId || a.componentId - b.componentId);
}
