import TuningPanel from './tuning/TuningPanel';
import HammerDevicePanel from './HammerDevicePanel';

export default function HammerTuningPanel({ sessionId }: { sessionId: string }) {
  return <HammerDevicePanel sessionId={sessionId}>{device => <TuningPanel key={device.source?.key} device={device} />}</HammerDevicePanel>;
}
