import { useState } from 'react';
import { useSessionStore, selectActiveConfig } from '../../store/useSessionStore';
import SessionToolbar from './SessionToolbar';
import SessionEmptyState from './SessionEmptyState';
import RawConsolePanel from './RawConsolePanel';
import SendPanel from './SendPanel';
import SessionLogPanel from './SessionLogPanel';
import DecodedMessagesPanel from './DecodedMessagesPanel';
import PlotPanel from './PlotPanel';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  onEditSession?: (sessionId: string) => void;
}

// ---------------------------------------------------------------------------
// Placeholder (still used by decoded / plot / protocol)
// ---------------------------------------------------------------------------

function PlaceholderPanel({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center h-full text-slate-600 text-xs">
      <span className="bg-slate-800 px-3 py-1 rounded">{label} — coming in later phase</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab definition
// ---------------------------------------------------------------------------

type TabId = 'raw' | 'send' | 'decoded' | 'plot' | 'protocol' | 'logs';

const TABS: { id: TabId; label: string }[] = [
  { id: 'raw', label: 'Raw' },
  { id: 'send', label: 'Send' },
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
  const [activeTab, setActiveTab] = useState<TabId>('raw');

  if (!activeSessionId || !config) {
    return <SessionEmptyState />;
  }

  const renderTabContent = () => {
    switch (activeTab) {
      case 'raw':
        return <RawConsolePanel sessionId={activeSessionId} />;
      case 'send':
        return <SendPanel sessionId={activeSessionId} />;
      case 'logs':
        return <SessionLogPanel sessionId={activeSessionId} />;
      case 'decoded':
        return <DecodedMessagesPanel sessionId={activeSessionId} />;
      case 'plot':
        return <PlotPanel sessionId={activeSessionId} />;
      case 'protocol':
        return <PlaceholderPanel label="Protocol Panel" />;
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
      <div className="flex-1 overflow-hidden">{renderTabContent()}</div>
    </div>
  );
}
