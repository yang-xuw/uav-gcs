import TuningPanel from './tuning/TuningPanel';
import { useParameterDevice } from './parameters/useParameterDevice';

export default function MavlinkTuningPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  return <TuningPanel key={device.source?.key ?? sessionId} device={device} />;
}
