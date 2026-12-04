import { parameterSourceKey } from '../../../../models/parameters';
import { sessionDraft, useDeviceHandoffStore } from '../../../../services/automation/deviceHandoffs';
import { useSessionStore } from '../../../../store/useSessionStore';
import ActuatorPanel from './actuators/ActuatorPanel';
import HammerDevicePanel from './HammerDevicePanel';

export default function HammerActuatorPanel({ sessionId }: { sessionId: string }) {
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const draft = useDeviceHandoffStore(state => sessionDraft(state, 'actuator', sessionId, generation));
  return <HammerDevicePanel sessionId={sessionId} sourceKey={draft && parameterSourceKey(draft.identity)}>
    {device => <ActuatorPanel key={JSON.stringify([device.source?.key, generation, device.peerConnectedAtMs])} device={device} />}
  </HammerDevicePanel>;
}
