import { lazy, Suspense, useEffect, useMemo } from 'react';
import { X } from 'lucide-react';
import { useSessionStore, selectActiveConfig } from '../../store/useSessionStore';
import { isSessionArchiveConfig } from '../../services/SessionArchive';
import { EMPTY_DYNAMIC_SESSION_PANELS } from '../../models/sessionWorkspace';
import { requestConfirmation } from '../../store/useConfirmDialogStore';
import PanelErrorBoundary from './PanelErrorBoundary';
import SessionToolbar from './SessionToolbar';
import SessionEmptyState from './SessionEmptyState';
import {
  SESSION_PANEL_TABS,
  MAVLINK_TOOL_PANEL_TABS,
  loadDecodedMessagesPanel,
  loadIoPanel,
  loadMavlinkLogBrowserPanel,
  loadMavlinkParameterPanel,
  loadPlotPanel,
  loadProtocolPanelHost,
  loadSessionLogPanel,
  preloadSessionPanel,
  scheduleSessionPanelPreload,
  type MavlinkToolPanelTabId,
  type SessionPanelTabId,
} from './sessionPanelPreload';

const IoPanel = lazy(loadIoPanel);
const SessionLogPanel = lazy(loadSessionLogPanel);
const DecodedMessagesPanel = lazy(loadDecodedMessagesPanel);
const PlotPanel = lazy(loadPlotPanel);
const ProtocolPanelHost = lazy(loadProtocolPanelHost);
const MavlinkParameterPanel = lazy(loadMavlinkParameterPanel);
const MavlinkLogBrowserPanel = lazy(loadMavlinkLogBrowserPanel);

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
  const requestedTab = useSessionStore((s) => (
    activeSessionId ? s.activePanelBySession[activeSessionId] : undefined
  ));
  const dynamicTabs = useSessionStore((s) => (
    activeSessionId
      ? s.dynamicPanelsBySession[activeSessionId] ?? EMPTY_DYNAMIC_SESSION_PANELS
      : EMPTY_DYNAMIC_SESSION_PANELS
  ));
  const repeatSendActive = useSessionStore((s) => (
    activeSessionId ? Boolean(s.repeatSendActiveBySession[activeSessionId]) : false
  ));
  const setSessionActivePanel = useSessionStore((s) => s.setSessionActivePanel);
  const openSessionDynamicPanel = useSessionStore((s) => s.openSessionDynamicPanel);
  const closeSessionDynamicPanel = useSessionStore((s) => s.closeSessionDynamicPanel);

  useEffect(() => {
    if (!activeSessionId) return undefined;
    return scheduleSessionPanelPreload();
  }, [activeSessionId]);

  const availableBaseTabs = useMemo(() => {
    if (!config) return [];
    const isArchive = isSessionArchiveConfig(config);
    return SESSION_PANEL_TABS.filter((tab) => {
      switch (tab.availability) {
        case 'always':
          return true;
        case 'console':
          return config.transport.kind !== 'file' || isArchive;
        case 'decoded':
          return Boolean(caps?.decodedView);
        case 'numeric':
          return Boolean(caps?.numericChannels);
        case 'protocol':
          return Boolean(caps?.protocolPanel);
      }
    });
  }, [caps, config]);

  if (!activeSessionId || !config) {
    return (
      <SessionEmptyState
        resourceKind={resourceKind}
        onCreateSession={onCreateSession}
      />
    );
  }

  const tabFallback = (
    <div className="flex h-full items-center justify-center text-xs text-slate-600">
      Loading panel...
    </div>
  );
  const availableDynamicTabs = config.parser.id === 'mavlink' ? dynamicTabs : [];
  const activeTab = requestedTab && (
    availableDynamicTabs.includes(requestedTab as MavlinkToolPanelTabId)
    || availableBaseTabs.some((tab) => tab.id === requestedTab)
  )
    ? requestedTab
    : availableBaseTabs[0]?.id ?? 'logs';

  const canLeaveConsole = async (nextTab: SessionPanelTabId): Promise<boolean> => {
    if (activeTab !== 'io' || nextTab === 'io' || !repeatSendActive) return true;
    return requestConfirmation({
      title: 'Leave Console?',
      message: 'A repeat send is running. Leaving Console will stop the repeated transmission.',
      confirmLabel: 'Leave Console',
      tone: 'warning',
    });
  };

  const setActiveTab = async (tab: SessionPanelTabId) => {
    if (!await canLeaveConsole(tab)) return;
    preloadSessionPanel(tab);
    setSessionActivePanel(activeSessionId, tab);
  };
  const openDynamicTab = async (tab: MavlinkToolPanelTabId) => {
    if (!await canLeaveConsole(tab)) return;
    preloadSessionPanel(tab);
    openSessionDynamicPanel(activeSessionId, tab);
  };
  const closeDynamicTab = (tab: MavlinkToolPanelTabId) => {
    closeSessionDynamicPanel(activeSessionId, tab);
    if (activeTab === tab) {
      const fallbackTab = availableBaseTabs[0]?.id ?? 'logs';
      setSessionActivePanel(activeSessionId, fallbackTab);
    }
  };

  const renderTabContent = (tab: SessionPanelTabId) => {
    switch (tab) {
      case 'io':
        return <IoPanel sessionId={activeSessionId} />;
      case 'logs':
        return <SessionLogPanel sessionId={activeSessionId} />;
      case 'decoded':
        return <DecodedMessagesPanel sessionId={activeSessionId} />;
      case 'plot':
        return <PlotPanel sessionId={activeSessionId} />;
      case 'protocol':
        return <ProtocolPanelHost sessionId={activeSessionId} onOpenPanel={openDynamicTab} />;
      case 'mavlink-params':
        return <MavlinkParameterPanel sessionId={activeSessionId} />;
      case 'mavlink-sdlogs':
        return <MavlinkLogBrowserPanel sessionId={activeSessionId} />;
    }
  };

  return (
    <div className="flex flex-col h-full">
      <SessionToolbar
        sessionId={activeSessionId}
        onEdit={onEditSession ? () => onEditSession(activeSessionId) : undefined}
      />

      {workspaceError && (
        <div className="mx-3 mt-2 bg-red-900/40 border border-red-700 rounded px-3 py-2 text-xs text-red-300 flex items-center justify-between">
          <span className="truncate">{workspaceError}</span>
          <button
            onClick={() => setSessionWorkspaceError(activeSessionId, null)}
            className="ml-2 shrink-0 text-red-400 hover:text-red-200"
            title="Dismiss error"
          >
            ×
          </button>
        </div>
      )}

      <div
        role="tablist"
        aria-label={`${config.name} views`}
        className="plot-scrollbar-horizontal flex h-11 shrink-0 items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-slate-800 bg-slate-950 px-4"
      >
        {availableBaseTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => void setActiveTab(tab.id)}
            onFocus={() => preloadSessionPanel(tab.id)}
            onMouseEnter={() => preloadSessionPanel(tab.id)}
            className={`flex h-10 shrink-0 items-center border-b-2 px-3 text-[13px] font-medium transition-colors ${
              activeTab === tab.id
                ? 'border-emerald-400 text-slate-100'
                : 'border-transparent text-slate-500 hover:border-slate-700 hover:text-slate-300'
            }`}
          >
            {tab.label}
          </button>
        ))}
        {availableDynamicTabs.map((tab) => {
          const label = MAVLINK_TOOL_PANEL_TABS[tab].label;
          const isActive = activeTab === tab;
          return (
            <div
              key={tab}
              role="presentation"
              className={`group inline-flex h-10 shrink-0 items-center border-b-2 text-[13px] font-medium transition-colors ${
                isActive
                  ? 'border-emerald-400 text-slate-200'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => void setActiveTab(tab)}
                onFocus={() => preloadSessionPanel(tab)}
                onMouseEnter={() => preloadSessionPanel(tab)}
                className="flex h-full items-center px-3"
              >
                {label}
              </button>
              <button
                type="button"
                onClick={() => closeDynamicTab(tab)}
                title={`Close ${label}`}
                className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded text-slate-600 transition-colors hover:bg-slate-800 hover:text-slate-200"
              >
                <X size={11} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="min-h-0 flex-1 overflow-hidden">
        <PanelErrorBoundary
          key={`${activeSessionId}:${activeTab}`}
          fallbackLabel="This panel crashed. Switch tabs or reselect the session."
        >
          <Suspense fallback={tabFallback}>
            {renderTabContent(activeTab)}
          </Suspense>
        </PanelErrorBoundary>
      </div>
    </div>
  );
}
