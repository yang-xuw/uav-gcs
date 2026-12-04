// Public store facade. Domain reducers live in session/; UI and IPC contracts live in models/.
import { create } from 'zustand';
import { enforceCacheBudget } from './session/cacheBudget';
import { initialSessionState } from './session/initialState';
import { createParameterSlice } from './session/parameterSlice';
import { createRemoteLogSlice } from './session/remoteLogSlice';
import { createRuntimeSlice } from './session/runtimeSlice';
import { createShellSlice } from './session/shellSlice';
import { createTelemetrySlice } from './session/telemetrySlice';
import type { SessionState } from './session/types';
import { createWorkspaceSlice } from './session/workspaceSlice';
import { createConfigurationSlice } from './session/configurationSlice';
import { createRadioSlice } from './session/radioSlice';
import { createTuningSlice } from './session/tuningSlice';
import { reconcileVehicleCapabilities } from './session/vehicleCapabilities';
import { createMessageIntervalSlice } from './session/messageIntervalSlice';
import { createLogParameterSlice } from './session/logParameterSlice';

export const useSessionStore = create<SessionState>((set, get, api) => {
  const boundedSet: typeof set = (update, replace) => {
    set(state => {
      const patch = typeof update === 'function' ? update(state) : update;
      const next = (replace ? patch : { ...state, ...patch }) as SessionState;
      return enforceCacheBudget(state, reconcileVehicleCapabilities(state, next));
    }, true);
  };
  api.setState = boundedSet;
  const args = [boundedSet, get, api] as const;
  return {
    ...initialSessionState,
    ...createRuntimeSlice(...args),
    ...createShellSlice(...args),
    ...createTelemetrySlice(...args),
    ...createParameterSlice(...args),
    ...createRemoteLogSlice(...args),
    ...createWorkspaceSlice(...args),
    ...createConfigurationSlice(...args),
    ...createRadioSlice(...args),
    ...createTuningSlice(...args),
    ...createMessageIntervalSlice(...args),
    ...createLogParameterSlice(...args),
  };
});
