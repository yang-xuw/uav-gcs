import ParameterBrowser from './common/parameters/ParameterBrowser';
import { useParameterDevice } from './common/parameters/useParameterDevice';
import Px4ParameterBrowser from './px4/Px4ParameterBrowser';

export default function MavlinkParameterPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  return device.source?.family === 'px4'
    ? <Px4ParameterBrowser key={device.source.key} device={device} />
    : <ParameterBrowser key={device.source?.key ?? sessionId} device={device} />;
}
