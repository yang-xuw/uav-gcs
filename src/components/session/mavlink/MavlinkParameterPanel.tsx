import ParameterBrowser from './common/parameters/ParameterBrowser';
import { useParameterDevice } from './common/parameters/useParameterDevice';
import Px4ParameterBrowser from './px4/Px4ParameterBrowser';
import ParameterProfileControls from './hammer/parameters/ParameterProfileControls';

export default function MavlinkParameterPanel({ sessionId }: { sessionId: string }) {
  const device = useParameterDevice(sessionId);
  return device.source?.family === 'px4'
    ? <Px4ParameterBrowser key={device.source.key} device={device} />
    : <ParameterBrowser key={device.source?.key ?? sessionId} device={device}
      profileControls={device.source?.family === 'hammer' && <ParameterProfileControls
        key={`${device.source.key}:${device.generation}:${device.peerConnectedAtMs ?? 0}`} device={device} />} />;
}
