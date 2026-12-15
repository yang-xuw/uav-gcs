import { create } from 'zustand';
import { parameterSourceKey } from '../../models/parameters';
import type { BootloaderFound } from '../TauriBridge';
import type { DeviceIdentity } from './deviceTarget';

/** The PX4 Shell mounted in the workspace and the shell it holds on the link. */
export interface ShellView {
  identity: DeviceIdentity;
  shellId: string;
  opened: boolean;
  error: string | null;
}

interface ActuatorView {
  identity: DeviceIdentity;
  sending: boolean;
  blocked: string;
  error: string;
}

/** Device views the panels report, so automation tools can observe and drive what the operator sees. */
interface DeviceViewStore {
  px4Bootloader: BootloaderFound | null;
  /** The device an automation client asked the PX4 Shell of each session to open. */
  shellTargets: Record<string, DeviceIdentity>;
  shellViews: Record<string, ShellView>;
  actuatorViews: Record<string, ActuatorView>;
}

export const useDeviceViewStore = create<DeviceViewStore>(() => ({
  px4Bootloader: null,
  shellTargets: {},
  shellViews: {},
  actuatorViews: {},
}));

export function sameDeviceIdentity(left: DeviceIdentity, right: DeviceIdentity) {
  return left.sessionId === right.sessionId && left.generation === right.generation && left.peerConnectedAtMs === right.peerConnectedAtMs
    && parameterSourceKey(left) === parameterSourceKey(right);
}

export function requestShellTarget(identity: DeviceIdentity) {
  useDeviceViewStore.setState(state => ({ shellTargets: { ...state.shellTargets, [identity.sessionId]: identity } }));
}

/** The operator chose another vehicle in the PX4 Shell. */
export function clearShellTarget(sessionId: string) {
  useDeviceViewStore.setState(state => {
    if (!state.shellTargets[sessionId]) return state;
    const shellTargets = { ...state.shellTargets };
    delete shellTargets[sessionId];
    return { shellTargets };
  });
}

export function reportShellView(view: ShellView) {
  useDeviceViewStore.setState(state => ({ shellViews: { ...state.shellViews, [view.identity.sessionId]: view } }));
}

export function closeShellView(sessionId: string, shellId: string) {
  useDeviceViewStore.setState(state => {
    if (state.shellViews[sessionId]?.shellId !== shellId) return state;
    const shellViews = { ...state.shellViews };
    delete shellViews[sessionId];
    return { shellViews };
  });
}

export function reportActuatorView(view: ActuatorView): () => void {
  const { sessionId } = view.identity;
  useDeviceViewStore.setState(state => ({ actuatorViews: { ...state.actuatorViews, [sessionId]: view } }));
  return () => useDeviceViewStore.setState(state => {
    if (state.actuatorViews[sessionId] !== view) return state;
    const actuatorViews = { ...state.actuatorViews };
    delete actuatorViews[sessionId];
    return { actuatorViews };
  });
}

export function reportPx4Bootloader(px4Bootloader: BootloaderFound | null) {
  useDeviceViewStore.setState({ px4Bootloader });
}
