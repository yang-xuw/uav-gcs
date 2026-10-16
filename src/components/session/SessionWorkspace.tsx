import { useEffect, useMemo } from 'react';
import { EMPTY_DYNAMIC_SESSION_PANELS } from '../../models/sessionWorkspace';
import { selectActiveConfig } from '../../store/session/selectors';
import { useSessionStore } from '../../store/useSessionStore';
import SessionEmptyState from './SessionEmptyState';
import SessionToolbar from './SessionToolbar';
import SessionPanelHost from './workspace/SessionPanelHost';
import {
  getAvailableBaseSessionPanels,
  getSessionPanelDescriptor,
  scheduleSessionPanelPreload,
} from './workspace/sessionPanelRegistry';
import SessionTabBar from './workspace/SessionTabBar';
import SessionWorkspaceError from './workspace/SessionWorkspaceError';
import { useSessionPanelNavigation } from './workspace/useSessionPanelNavigation';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  onEditSession?: (sessionId: string) => void;
  resourceKind: 'live' | 'logs';
  onCreateSession?: () => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SessionWorkspace({
  onEditSession,
  resourceKind,
  onCreateSession,
}: Props) {
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const config = useSessionStore(selectActiveConfig);
  const caps = useSessionStore((s) => {
    if (!config) return null;
    return s.parserDescriptors.find((descriptor) => descriptor.id === config.parser.id)?.capabilities ?? null;
  });
  const workspaceError = useSessionStore((s) => (
    activeSessionId ? s.workspaceErrorsBySession[activeSessionId] ?? null : null
  ));
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);
  const dynamicTabs = useSessionStore((s) => (
    activeSessionId
      ? s.dynamicPanelsBySession[activeSessionId] ?? EMPTY_DYNAMIC_SESSION_PANELS
      : EMPTY_DYNAMIC_SESSION_PANELS
  ));
  useEffect(() => {
    if (!activeSessionId) return undefined;
    return scheduleSessionPanelPreload();
  }, [activeSessionId]);

  const availableBaseTabs = useMemo(() => {
    if (!config) return [];
    return getAvailableBaseSessionPanels({ config, capabilities: caps });
  }, [caps, config]);

  const availableDynamicTabs = useMemo(() => {
    if (!config) return EMPTY_DYNAMIC_SESSION_PANELS;
    const context = { config, capabilities: caps };
    return dynamicTabs.filter((panelId) => (
      getSessionPanelDescriptor(panelId).isAvailable(context)
    ));
  }, [caps, config, dynamicTabs]);

  const {
    activePanel,
    selectPanel,
    openDynamicPanel,
    closeDynamicPanel,
  } = useSessionPanelNavigation({
    sessionId: activeSessionId,
    basePanels: availableBaseTabs,
    dynamicPanels: availableDynamicTabs,
  });

  if (!activeSessionId || !config) {
    return (
      <SessionEmptyState
        resourceKind={resourceKind}
        onCreateSession={onCreateSession}
      />
    );
  }

  return (
    <div className="flex flex-col h-full">
      <SessionToolbar
        sessionId={activeSessionId}
        onEdit={onEditSession ? () => onEditSession(activeSessionId) : undefined}
      />

      <SessionWorkspaceError
        message={workspaceError}
        onDismiss={() => setSessionWorkspaceError(activeSessionId, null)}
      />

      {availableBaseTabs.length + availableDynamicTabs.length > 1 && (
        <SessionTabBar
          label={`${config.name} views`}
          activePanel={activePanel}
          basePanels={availableBaseTabs}
          dynamicPanels={availableDynamicTabs}
          onSelectPanel={(panel) => void selectPanel(panel)}
          onCloseDynamicPanel={closeDynamicPanel}
        />
      )}

      <SessionPanelHost
        sessionId={activeSessionId}
        activePanel={activePanel}
        onOpenDynamicPanel={(panel) => void openDynamicPanel(panel)}
      />
    </div>
  );
}
