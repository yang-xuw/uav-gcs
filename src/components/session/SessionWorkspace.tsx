import { lazy, Suspense, useState } from 'react';
import { useSessionStore, selectActiveConfig } from '../../store/useSessionStore';
import PanelErrorBoundary from './PanelErrorBoundary';
import SessionToolbar from './SessionToolbar';
import SessionEmptyState from './SessionEmptyState';

const IoPanel = lazy(() => import('./IoPanel'));
const SessionLogPanel = lazy(() => import('./SessionLogPanel'));
const DecodedMessagesPanel = lazy(() => import('./DecodedMessagesPanel'));
const PlotPanel = lazy(() => import('./PlotPanel'));
const ProtocolPanelHost = lazy(() => import('./ProtocolPanelHost'));

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  onEditSession?: (sessionId: string) => void;
}

// ---------------------------------------------------------------------------
// Tab definition
// ---------------------------------------------------------------------------

type TabId = 'io' | 'decoded' | 'plot' | 'protocol' | 'logs';

const TABS: { id: TabId; label: string }[] = [
  { id: 'io', label: 'I/O' },
  { id: 'decoded', label: 'Decoded' },
  { id: 'plot', label: 'Plot' },
  { id: 'protocol', label: 'Protocol' },
  { id: 'logs', label: 'Logs' },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SessionWorkspace({ onEditSession }: Props) {
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const config = useSessionStore(selectActiveConfig);
  const workspaceError = useSessionStore((s) => s.workspaceError);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);
  const [tabState, setTabState] = useState<{ sessionId: string | null; tab: TabId }>({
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
  const setActiveTab = (tab: TabId) => {
    setTabState({ sessionId: activeSessionId, tab });
  };

  const renderTabContent = () => {
    switch (activeTab) {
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
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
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
      <div className="flex-1 overflow-hidden">
        <PanelErrorBoundary
          key={`${activeSessionId}:${activeTab}`}
          fallbackLabel="This panel crashed. Switch tabs or reselect the session."
        >
          <Suspense fallback={tabFallback}>
            {renderTabContent()}
          </Suspense>
        </PanelErrorBoundary>
      </div>
    </div>
  );
}
