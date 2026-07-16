import { useCallback } from 'react';
import type {
  MavlinkToolPanelTabId,
  SessionPanelTabId,
} from '../../../models/sessionWorkspace';
import { useSessionStore } from '../../../store/useSessionStore';
import { preloadSessionPanel, type SessionPanelDescriptor } from './sessionPanelRegistry';

interface UseSessionPanelNavigationOptions {
  sessionId: string | null;
  basePanels: readonly SessionPanelDescriptor[];
  dynamicPanels: readonly MavlinkToolPanelTabId[];
}

export function resolveActiveSessionPanel(
  requestedPanel: SessionPanelTabId | undefined,
  basePanels: readonly SessionPanelDescriptor[],
  dynamicPanels: readonly MavlinkToolPanelTabId[],
): SessionPanelTabId {
  if (
    requestedPanel
    && (
      dynamicPanels.includes(requestedPanel as MavlinkToolPanelTabId)
      || basePanels.some((panel) => panel.id === requestedPanel)
    )
  ) {
    return requestedPanel;
  }

  return basePanels[0]?.id ?? 'logs';
}

export function useSessionPanelNavigation({
  sessionId,
  basePanels,
  dynamicPanels,
}: UseSessionPanelNavigationOptions) {
  const requestedPanel = useSessionStore((state) => (
    sessionId ? state.activePanelBySession[sessionId] : undefined
  ));
  const setSessionActivePanel = useSessionStore((state) => state.setSessionActivePanel);
  const openSessionDynamicPanel = useSessionStore((state) => state.openSessionDynamicPanel);
  const closeSessionDynamicPanel = useSessionStore((state) => state.closeSessionDynamicPanel);

  const activePanel = resolveActiveSessionPanel(requestedPanel, basePanels, dynamicPanels);

  const selectPanel = useCallback((panel: SessionPanelTabId) => {
    if (!sessionId) return;
    preloadSessionPanel(panel);
    setSessionActivePanel(sessionId, panel);
  }, [sessionId, setSessionActivePanel]);

  const openDynamicPanel = useCallback((panel: MavlinkToolPanelTabId) => {
    if (!sessionId) return;
    preloadSessionPanel(panel);
    openSessionDynamicPanel(sessionId, panel);
  }, [openSessionDynamicPanel, sessionId]);

  const closeDynamicPanel = useCallback((panel: MavlinkToolPanelTabId) => {
    if (!sessionId) return;
    closeSessionDynamicPanel(sessionId, panel);
    if (activePanel === panel) {
      setSessionActivePanel(sessionId, basePanels[0]?.id ?? 'logs');
    }
  }, [activePanel, basePanels, closeSessionDynamicPanel, sessionId, setSessionActivePanel]);

  return {
    activePanel,
    selectPanel,
    openDynamicPanel,
    closeDynamicPanel,
  };
}
