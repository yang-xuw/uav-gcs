import { useSessionStore } from '../../../../store/useSessionStore';
import ActuatorPanel from './actuators/ActuatorPanel';
import HammerDevicePanel from './HammerDevicePanel';

export default function HammerActuatorPanel({ sessionId }: { sessionId: string }) {
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  return <HammerDevicePanel sessionId={sessionId}>
    {device => <ActuatorPanel key={JSON.stringify([device.source?.key, generation, device.peerConnectedAtMs])} device={device} />}
  </HammerDevicePanel>;
}
