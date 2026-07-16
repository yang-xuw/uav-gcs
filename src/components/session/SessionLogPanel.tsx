import { PanelToolbar, PanelToolbarSpacer } from './shared/PanelToolbar';
import SessionLogList from './events/SessionLogList';
import { useSessionLogPanel } from './events/useSessionLogPanel';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function SessionLogPanel({ sessionId }: Props) {
  const logPanel = useSessionLogPanel(sessionId);

  return (
    <div className="flex flex-col h-full bg-slate-950">
      <PanelToolbar>
        <span className="text-slate-500 tabular-nums">{logPanel.entries.length} entries</span>

        <PanelToolbarSpacer />

        <button
          onClick={logPanel.togglePause}
          className={`px-2 py-0.5 text-[10px] rounded ${
            logPanel.paused
              ? 'bg-amber-900/40 text-amber-300'
              : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          {logPanel.paused ? 'Paused' : 'Pause'}
        </button>

        <button
          onClick={logPanel.toggleAutoScroll}
          className={`px-2 py-0.5 text-[10px] rounded ${
            logPanel.autoScroll ? 'text-slate-300' : 'text-slate-600'
          }`}
        >
          Auto-scroll {logPanel.autoScroll ? 'On' : 'Off'}
        </button>

        <button
          onClick={logPanel.clear}
          className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
        >
          Clear
        </button>
      </PanelToolbar>

      <SessionLogList
        entries={logPanel.entries}
        isLive={logPanel.isLive}
        listRef={logPanel.listRef}
      />
    </div>
  );
}
