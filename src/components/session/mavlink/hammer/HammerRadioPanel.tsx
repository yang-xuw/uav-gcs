import RadioPanel from './radio/RadioPanel';
import HammerDevicePanel from './HammerDevicePanel';

export default function HammerRadioPanel({ sessionId }: { sessionId: string }) {
  return <HammerDevicePanel sessionId={sessionId}>{device => <RadioPanel key={device.source?.key} device={device} />}</HammerDevicePanel>;
}
