import { lazy, Suspense, useState } from 'react';
import { useSessionStore, selectActiveConfig } from '../../store/useSessionStore';
import PanelErrorBoundary from './PanelErrorBoundary';
import SessionToolbar from './SessionToolbar';
import SessionEmptyState from './SessionEmptyState';
import {
  SESSION_PANEL_TABS,
  loadDecodedMessagesPanel,
  loadIoPanel,
  loadPlotPanel,
  loadProtocolPanelHost,
  loadSessionLogPanel,
  preloadSessionPanel,
  type SessionPanelTabId,
} from './sessionPanelPreload';

const IoPanel = lazy(loadIoPanel);
const SessionLogPanel = lazy(loadSessionLogPanel);
const DecodedMessagesPanel = lazy(loadDecodedMessagesPanel);
const PlotPanel = lazy(loadPlotPanel);
const ProtocolPanelHost = lazy(loadProtocolPanelHost);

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
  const selectedPeerId = useSessionStore((s) =>
    activeSessionId ? s.selectedPeerBySession[activeSessionId] ?? null : null,
  );
  const workspaceError = useSessionStore((s) => s.workspaceError);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);
  const [tabState, setTabState] = useState<{ sessionId: string | null; tab: SessionPanelTabId }>({
    sessionId: null,
    tab: 'io',
  });

  if (!activeSessionId || !config) {
    return <SessionEmptyState />;
  }

  const tabFallback = (
    <div className="flex h-full items-center justify-center text-xs text-slate-600">
      Loading panel...
    </div>
  );
  const activeTab = tabState.sessionId === activeSessionId ? tabState.tab : 'io';
  const setActiveTab = (tab: SessionPanelTabId) => {
    setTabState({ sessionId: activeSessionId, tab });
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
        return <ProtocolPanelHost sessionId={activeSessionId} />;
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
      </div>

      {/* Tab content */}
      <div className="grid flex-1 overflow-hidden">
        {SESSION_PANEL_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <div
              key={`${activeSessionId}:${tab.id}:${selectedPeerId ?? 'all'}`}
              aria-hidden={!selected}
              className={`col-start-1 row-start-1 h-full min-h-0 overflow-hidden ${
                selected
                  ? 'visible z-10 pointer-events-auto'
                  : 'invisible z-0 pointer-events-none'
              }`}
            >
              <PanelErrorBoundary fallbackLabel="This panel crashed. Switch tabs or reselect the session.">
                <Suspense fallback={tabFallback}>
                  {renderTabContent(tab.id)}
                </Suspense>
              </PanelErrorBoundary>
            </div>
          );
        })}
      </div>
    </div>
  );
}
