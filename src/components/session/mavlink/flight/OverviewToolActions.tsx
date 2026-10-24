import { FileClock, Gamepad2, SlidersHorizontal, SlidersVertical, SquareTerminal, Waypoints } from 'lucide-react';
import type { MavlinkToolPanelTabId } from '../../../../models/sessionWorkspace';

interface Props {
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
  showLiveTools: boolean;
}

export default function OverviewToolActions({ onOpenPanel, showLiveTools }: Props) {
  return (
    <nav
      aria-label="Vehicle management"
      className="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5"
    >
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-params')}
        aria-label="Parameters"
        title="Open vehicle parameters"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <SlidersHorizontal size={14} />
        <span className="overview-tool-label">Parameters</span>
      </button>
      {showLiveTools && <button type="button" onClick={() => onOpenPanel?.('mavlink-actuator')}
        title="Open actuator configuration" aria-label="Actuator"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <Waypoints size={14} /><span className="overview-tool-label">Actuator</span>
      </button>}
      {showLiveTools && <button type="button" onClick={() => onOpenPanel?.('mavlink-radio')}
        title="Open radio configuration" aria-label="Radio"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <Gamepad2 size={14} /><span className="overview-tool-label">Radio</span>
      </button>}
      {showLiveTools && <button type="button" onClick={() => onOpenPanel?.('mavlink-tuning')}
        title="Open controller tuning" aria-label="Tuning"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <SlidersVertical size={14} /><span className="overview-tool-label">Tuning</span>
      </button>}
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
      {showLiveTools && <button type="button" onClick={() => onOpenPanel?.('mavlink-shell')}
        title="Open PX4 NSH over MAVLink" aria-label="Shell"
        className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
        <SquareTerminal size={14} /><span className="overview-tool-label">Shell</span>
      </button>}
    </nav>
  );
}
