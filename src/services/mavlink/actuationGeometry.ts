import type { ActuatorGeometrySnapshot } from '../../models/actuatorGeometry';
import type { VehicleAddress } from '../../models/mavlink/vehicle';
import { useSessionStore } from '../../store/useSessionStore';
import { geometryFromParameters, geometryFromProfile } from './hammer/actuators/geometry';
import { readProfileDevice } from './hammer/parameters/profileActions';
import { parseParameterProfile } from './hammer/parameters/profile';

export function captureDeviceGeometry(sessionId: string, generation: number, source: VehicleAddress): ActuatorGeometrySnapshot {
  const state = useSessionStore.getState();
  const peer = state.peersBySession[sessionId]?.find(peer => peer.peerId === source.peerId);
  const { params, metadataHash } = readProfileDevice({ sessionId, generation, target: source, peerConnectedAtMs: peer?.connectedAtMs });
  return { geometry: geometryFromParameters(params), metadataHash, source: { ...source },
    label: `Device ${source.systemId}/${source.componentId}${source.peerAddr ? ` · ${source.peerAddr}` : ''}`,
    capturedAt: new Date().toISOString() };
}

export function geometryFileSnapshot(content: string, name: string): ActuatorGeometrySnapshot {
  const profile = parseParameterProfile(content);
  return { geometry: geometryFromProfile(profile), metadataHash: profile.metadataHash, label: name, capturedAt: profile.createdAt };
}
