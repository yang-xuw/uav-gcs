import ActuatorPanel from './actuators/ActuatorPanel';
import { useParameterDevice } from './parameters/useParameterDevice';

export default function MavlinkActuatorPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  return <ActuatorPanel key={device.source?.key ?? sessionId} device={device} />;
}
