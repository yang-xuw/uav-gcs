import type { ReactNode } from 'react';
import { useSessionStore } from '../../../../store/useSessionStore';
import { useParameterDevice, type ParameterDevice } from '../common/parameters/useParameterDevice';

export default function HammerDevicePanel({ sessionId, sourceKey, children }: {
  sessionId: string;
  sourceKey?: string;
  children: (device: ParameterDevice) => ReactNode;
}) {
  const device = useParameterDevice(sessionId, { family: 'hammer', protocol: 'hammer', sourceKey });
  if (device.source) return children(device);
  return <div className="flex h-full flex-col items-center justify-center gap-3 bg-slate-950 p-6 text-center text-sm text-slate-500">
    <p>No compatible Hammer device is identified for this connection.</p>
    <button type="button" className="rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-900"
      onClick={() => useSessionStore.getState().openSessionDynamicPanel(sessionId, 'mavlink-params')}>
      Open parameters
    </button>
  </div>;
}
