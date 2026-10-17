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
      className="flex shrink-0 items-center gap-1"
    >
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-params')}
        title="Open vehicle parameters in a separate session tab"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <SlidersHorizontal size={14} />
        <span className="max-[1100px]:hidden">Parameters</span>
      </button>
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-sdlogs')}
        title="Open vehicle logs in a separate session tab"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <FileClock size={14} />
        <span className="max-[1100px]:hidden">Vehicle logs</span>
      </button>
      {showShell && <button type="button" onClick={() => onOpenPanel?.('mavlink-shell')}
        title="Open PX4 NSH over MAVLink" aria-label="Shell"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <SquareTerminal size={14} /><span className="max-[1100px]:hidden">Shell</span>
      </button>}
    </nav>
  );
}
