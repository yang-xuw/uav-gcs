import { FileClock, Gamepad2, SlidersHorizontal, SlidersVertical, SquareTerminal, Waypoints } from 'lucide-react';
import type { VehicleFeature } from '../../../models/mavlink/vehicle';
import type { MavlinkToolPanelTabId } from '../../../models/sessionWorkspace';

export const VEHICLE_TOOLS = [
  { id: 'mavlink-params', label: 'Parameters', feature: 'parameters', Icon: SlidersHorizontal, liveOnly: false },
  { id: 'mavlink-actuator', label: 'Actuator', feature: 'actuator', Icon: Waypoints, liveOnly: true },
  { id: 'mavlink-radio', label: 'Radio', feature: 'radio', Icon: Gamepad2, liveOnly: true },
  { id: 'mavlink-tuning', label: 'Tuning', feature: 'tuning', Icon: SlidersVertical, liveOnly: true },
  { id: 'mavlink-sdlogs', label: 'Vehicle logs', feature: 'logs', Icon: FileClock, liveOnly: false },
  { id: 'mavlink-shell', label: 'Shell', feature: 'shell', Icon: SquareTerminal, liveOnly: true },
] as const satisfies ReadonlyArray<{ id: MavlinkToolPanelTabId; label: string; feature: VehicleFeature; Icon: typeof FileClock; liveOnly: boolean }>;
