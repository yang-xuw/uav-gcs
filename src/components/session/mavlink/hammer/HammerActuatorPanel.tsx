import ActuatorPanel from './actuators/ActuatorPanel';
import HammerDevicePanel from './HammerDevicePanel';

export default function HammerActuatorPanel({ sessionId }: { sessionId: string }) {
  return <HammerDevicePanel sessionId={sessionId}>{device => <ActuatorPanel key={device.source?.key} device={device} />}</HammerDevicePanel>;
}
