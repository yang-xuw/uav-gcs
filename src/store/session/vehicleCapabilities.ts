import type { HammerDeviceCapabilities } from '../../models/mavlink/vehicle';
import { parameterSourceKey } from '../../models/parameters';
import { hammerFeatures } from '../../services/mavlink/hammer/profile';
import type { SessionState } from './types';

/** Keep discovered capabilities while a refresh temporarily clears current values. */
export function reconcileVehicleCapabilities(previous: SessionState, next: SessionState): SessionState {
  if (previous.mavlinkParamsBySession === next.mavlinkParamsBySession
    && previous.parameterDefinitionsBySession === next.parameterDefinitionsBySession
    && previous.parameterActivityBySession === next.parameterActivityBySession) return next;

  let sessions = next.hammerDevicesBySession;
  for (const id of Object.keys(next.sessionsById)) {
    if (previous.mavlinkParamsBySession[id] === next.mavlinkParamsBySession[id]
      && previous.parameterDefinitionsBySession[id] === next.parameterDefinitionsBySession[id]
      && previous.parameterActivityBySession[id] === next.parameterActivityBySession[id]) continue;
    const params = Object.values(next.mavlinkParamsBySession[id] ?? {});
    const definitions = next.parameterDefinitionsBySession[id] ?? {};
    const activities = next.parameterActivityBySession[id] ?? {};
    const known = sessions[id] ?? {};
    let devices = known;
    const evidence = new Map(Object.entries(known));
    for (const source of [...params.filter(param => param.protocol === 'hammer'),
      ...Object.values(definitions).filter(definition => Boolean(definition.metadataHash)),
      ...Object.values(activities).filter(activity => activity.protocol === 'hammer' && activity.state === 'ready')]) {
      const key = parameterSourceKey(source);
      if (!evidence.has(key)) evidence.set(key, { systemId: source.systemId, componentId: source.componentId,
        peerId: source.peerId, peerAddr: source.peerAddr, features: [] });
    }
    for (const [key, source] of evidence) {
      const discovered = hammerFeatures(params.filter(param => parameterSourceKey(param) === key));
      const complete = activities[key]?.protocol === 'hammer' && activities[key]?.state === 'ready';
      const features = complete ? discovered : [...new Set([...source.features, ...discovered])].sort();
      const capability: HammerDeviceCapabilities = { ...source, features };
      if (known[key] && known[key].features.join() === features.join()) continue;
      if (devices === known) devices = { ...known };
      devices[key] = capability;
    }
    if (devices === known) continue;
    if (sessions === next.hammerDevicesBySession) sessions = { ...sessions };
    sessions[id] = devices;
  }
  return sessions === next.hammerDevicesBySession ? next : { ...next, hammerDevicesBySession: sessions };
}
