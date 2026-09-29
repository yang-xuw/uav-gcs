export type BaseSessionPanelTabId =
  | 'terminal'
  | 'io'
  | 'decoded'
  | 'plot'
  | 'protocol'
  | 'logs';
export type MavlinkToolPanelTabId = 'mavlink-params' | 'mavlink-sdlogs';
export type SessionPanelTabId = BaseSessionPanelTabId | MavlinkToolPanelTabId;

export const EMPTY_DYNAMIC_SESSION_PANELS: MavlinkToolPanelTabId[] = [];
