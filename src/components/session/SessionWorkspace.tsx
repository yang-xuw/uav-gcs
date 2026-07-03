import { lazy, Suspense, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useSessionStore, selectActiveConfig } from '../../store/useSessionStore';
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
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SessionWorkspace({ onEditSession }: Props) {
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const config = useSessionStore(selectActiveConfig);
  const workspaceError = useSessionStore((s) => s.workspaceError);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);
  const [tabState, setTabState] = useState<{ sessionId: string | null; tab: SessionPanelTabId }>({
    sessionId: null,
    tab: 'io',
  });
  const [dynamicTabsBySession, setDynamicTabsBySession] = useState<
    Record<string, MavlinkToolPanelTabId[]>
  >({});

  useEffect(() => {
    if (!activeSessionId) return undefined;
    return scheduleSessionPanelPreload();
  }, [activeSessionId]);

  if (!activeSessionId || !config) {
    return <SessionEmptyState />;
  }

  const tabFallback = (
    <div className="flex h-full items-center justify-center text-xs text-slate-600">
      Loading panel...
    </div>
  );
  const activeTab = tabState.sessionId === activeSessionId ? tabState.tab : 'io';
  const dynamicTabs = dynamicTabsBySession[activeSessionId] ?? [];
  const setActiveTab = (tab: SessionPanelTabId) => {
    preloadSessionPanel(tab);
    setTabState({ sessionId: activeSessionId, tab });
  };
  const openDynamicTab = (tab: MavlinkToolPanelTabId) => {
    preloadSessionPanel(tab);
    setDynamicTabsBySession((current) => {
      const currentTabs = current[activeSessionId] ?? [];
      if (currentTabs.includes(tab)) return current;
      return { ...current, [activeSessionId]: [...currentTabs, tab] };
    });
    setTabState({ sessionId: activeSessionId, tab });
  };
  const closeDynamicTab = (tab: MavlinkToolPanelTabId) => {
    setDynamicTabsBySession((current) => {
      const currentTabs = current[activeSessionId] ?? [];
      const nextTabs = currentTabs.filter((item) => item !== tab);
      return { ...current, [activeSessionId]: nextTabs };
    });
    if (activeTab === tab) {
      setTabState({ sessionId: activeSessionId, tab: 'protocol' });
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
            onClick={() => setWorkspaceError(null)}
            className="ml-2 shrink-0 text-red-400 hover:text-red-200"
            title="Dismiss error"
          >
            ×
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-0 bg-slate-950 border-b border-slate-800 px-3">
        {SESSION_PANEL_TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            onFocus={() => preloadSessionPanel(tab.id)}
            onMouseEnter={() => preloadSessionPanel(tab.id)}
            className={`px-3 py-1.5 text-xs border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-emerald-400 text-slate-200'
                : 'border-transparent text-slate-500 hover:text-slate-300'
            }`}
          >
            {tab.label}
          </button>
        ))}
        {dynamicTabs.map((tab) => {
          const label = MAVLINK_TOOL_PANEL_TABS[tab].label;
          const isActive = activeTab === tab;
          return (
            <div
              key={tab}
              className={`group inline-flex items-center border-b-2 text-xs transition-colors ${
                isActive
                  ? 'border-emerald-400 text-slate-200'
                  : 'border-transparent text-slate-500 hover:text-slate-300'
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveTab(tab)}
                onFocus={() => preloadSessionPanel(tab)}
                onMouseEnter={() => preloadSessionPanel(tab)}
                className="px-3 py-1.5"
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
