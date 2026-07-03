import { preloadProtocolPanels } from './protocolPanelPreload';

const PANEL_PRELOAD_TIMEOUT_MS = 1500;
const PANEL_PRELOAD_FALLBACK_DELAY_MS = 120;

export type BaseSessionPanelTabId = 'io' | 'decoded' | 'plot' | 'protocol' | 'logs';
export type MavlinkToolPanelTabId = 'mavlink-params' | 'mavlink-sdlogs';
export type SessionPanelTabId = BaseSessionPanelTabId | MavlinkToolPanelTabId;

export const SESSION_PANEL_TABS: { id: BaseSessionPanelTabId; label: string }[] = [
  { id: 'io', label: 'I/O' },
  { id: 'decoded', label: 'Decoded' },
  { id: 'plot', label: 'Plot' },
  { id: 'protocol', label: 'Protocol' },
  { id: 'logs', label: 'Logs' },
];

export const MAVLINK_TOOL_PANEL_TABS: Record<MavlinkToolPanelTabId, { label: string }> = {
  'mavlink-params': { label: 'Parameters' },
  'mavlink-sdlogs': { label: 'SD Logs' },
};

export const loadIoPanel = (() => {
  let promise: Promise<typeof import('./IoPanel')> | null = null;
  return () => {
    promise ??= import('./IoPanel');
    return promise;
  };
})();

export const loadSessionLogPanel = (() => {
  let promise: Promise<typeof import('./SessionLogPanel')> | null = null;
  return () => {
    promise ??= import('./SessionLogPanel');
    return promise;
  };
})();

export const loadDecodedMessagesPanel = (() => {
  let promise: Promise<typeof import('./DecodedMessagesPanel')> | null = null;
  return () => {
    promise ??= import('./DecodedMessagesPanel');
    return promise;
  };
})();

export const loadPlotPanel = (() => {
  let promise: Promise<typeof import('./PlotPanel')> | null = null;
  return () => {
    promise ??= import('./PlotPanel');
    return promise;
  };
})();

export const loadProtocolPanelHost = (() => {
  let promise: Promise<typeof import('./ProtocolPanelHost')> | null = null;
  return () => {
    promise ??= import('./ProtocolPanelHost');
    return promise;
  };
})();

export const loadMavlinkParameterPanel = (() => {
  let promise: Promise<typeof import('./mavlink/MavlinkParameterPanel')> | null = null;
  return () => {
    promise ??= import('./mavlink/MavlinkParameterPanel');
    return promise;
  };
})();

export const loadMavlinkLogBrowserPanel = (() => {
  let promise: Promise<typeof import('./mavlink/MavlinkLogBrowserPanel')> | null = null;
  return () => {
    promise ??= import('./mavlink/MavlinkLogBrowserPanel');
    return promise;
  };
})();

export function preloadSessionPanel(tab: SessionPanelTabId): void {
  switch (tab) {
    case 'io':
      void loadIoPanel().catch(() => {});
      return;
    case 'logs':
      void loadSessionLogPanel().catch(() => {});
      return;
    case 'decoded':
      void loadDecodedMessagesPanel().catch(() => {});
      return;
    case 'plot':
      void loadPlotPanel().catch(() => {});
      return;
    case 'protocol':
      void loadProtocolPanelHost().catch(() => {});
      preloadProtocolPanels();
      return;
    case 'mavlink-params':
      void loadMavlinkParameterPanel().catch(() => {});
      return;
    case 'mavlink-sdlogs':
      void loadMavlinkLogBrowserPanel().catch(() => {});
  }
}

export function preloadSessionPanels(): void {
  for (const tab of SESSION_PANEL_TABS) {
    preloadSessionPanel(tab.id);
  }
}

export function scheduleSessionPanelPreload(
  callback: () => void = preloadSessionPanels,
): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(callback, {
      timeout: PANEL_PRELOAD_TIMEOUT_MS,
    });
    return () => window.cancelIdleCallback(handle);
  }

  const timeoutId = window.setTimeout(callback, PANEL_PRELOAD_FALLBACK_DELAY_MS);
  return () => window.clearTimeout(timeoutId);
}
