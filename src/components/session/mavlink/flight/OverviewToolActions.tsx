import { FileClock, SlidersHorizontal } from 'lucide-react';
import type { MavlinkToolPanelTabId } from '../../../../models/sessionWorkspace';

interface Props {
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

export default function OverviewToolActions({ onOpenPanel }: Props) {
  return (
    <nav
      aria-label="Vehicle management"
      className="flex shrink-0 items-center gap-1"
    >
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-params')}
        title="Open vehicle parameters in a separate session tab"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <SlidersHorizontal size={14} />
        <span className="max-[1100px]:hidden">Parameters</span>
      </button>
      <button
        type="button"
        onClick={() => onOpenPanel?.('mavlink-sdlogs')}
        title="Open vehicle logs in a separate session tab"
        className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400"
      >
        <FileClock size={14} />
        <span className="max-[1100px]:hidden">Vehicle logs</span>
      </button>
    </nav>
  );
}
