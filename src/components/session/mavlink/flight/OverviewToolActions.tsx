import { FileClock, SlidersHorizontal, SquareTerminal } from 'lucide-react';
import type { MavlinkToolPanelTabId } from '../../../../models/sessionWorkspace';

interface Props {
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
  showShell: boolean;
}

export default function OverviewToolActions({ onOpenPanel, showShell }: Props) {
  return (
    <nav
      aria-label="Vehicle management"
      className="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5"
    >
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-params')}
        aria-label="Parameters"
        title="Open vehicle parameters in a separate session tab"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <SlidersHorizontal size={14} />
        <span className="overview-tool-label">Parameters</span>
      </button>
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-sdlogs')}
        aria-label="Vehicle logs"
        title="Open vehicle logs in a separate session tab"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <FileClock size={14} />
        <span className="overview-tool-label">Vehicle logs</span>
      </button>
      {showShell && <button type="button" onClick={() => onOpenPanel?.('mavlink-shell')}
        title="Open PX4 NSH over MAVLink" aria-label="Shell"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <SquareTerminal size={14} /><span className="overview-tool-label">Shell</span>
      </button>}
    </nav>
  );
}
