export type BaseSessionPanelTabId =
  | 'terminal'
  | 'io'
  | 'decoded'
  | 'plot'
  | 'log-params'
  | 'protocol'
  | 'logs';
export type MavlinkToolPanelTabId = 'mavlink-params' | 'mavlink-actuator' | 'mavlink-radio' | 'mavlink-tuning' | 'mavlink-sdlogs' | 'mavlink-shell';
export type SessionPanelTabId = BaseSessionPanelTabId | MavlinkToolPanelTabId;

export const EMPTY_DYNAMIC_SESSION_PANELS: MavlinkToolPanelTabId[] = [];
