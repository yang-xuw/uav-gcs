import { useMemo } from 'react';
import type { HammerDeviceCapabilities } from '../../../models/mavlink/vehicle';
import { vehicleTargets } from '../../../services/mavlink/vehicleProfiles';
import { EMPTY_MAVLINK_PARAMS, EMPTY_MAVLINK_PROTOCOL_STATS } from '../../../store/session/defaults';
import { useSessionStore } from '../../../store/useSessionStore';

const EMPTY_HAMMER: Record<string, HammerDeviceCapabilities> = {};
export function useVehicleTargets(sessionId: string) {
  const peer = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const stats = useSessionStore(state => state.mavlinkProtocolStatsBySession[sessionId] ?? EMPTY_MAVLINK_PROTOCOL_STATS);
  const params = useSessionStore(state => state.mavlinkParamsBySession[sessionId] ?? EMPTY_MAVLINK_PARAMS);
  const hammer = useSessionStore(state => state.hammerDevicesBySession[sessionId] ?? EMPTY_HAMMER);
  return useMemo(() => vehicleTargets(stats.sources, params, hammer, peer), [stats.sources, params, hammer, peer]);
}
