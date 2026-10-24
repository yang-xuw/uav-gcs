import RadioPanel from './radio/RadioPanel';
import { useParameterDevice } from './parameters/useParameterDevice';

export default function MavlinkRadioPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  return <RadioPanel key={device.source?.key ?? sessionId} device={device} />;
}
