import type { MavlinkToolPanelTabId } from '../../../../../models/sessionWorkspace';
import { useSessionStore } from '../../../../../store/useSessionStore';
import { useVehicleTargets } from '../../useVehicleTargets';
import { VEHICLE_TOOLS } from '../../vehicleTools';

interface Props {
  sessionId: string;
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

export default function OverviewToolActions({ sessionId, onOpenPanel }: Props) {
  const file = useSessionStore(state => state.sessionsById[sessionId]?.transport.kind === 'file');
  const targets = useVehicleTargets(sessionId);
  const features = new Set(targets.flatMap(target => target.features));
  const tools = VEHICLE_TOOLS.filter(tool => !tool.liveOnly || !file && features.has(tool.feature));
  return <nav aria-label="Vehicle management"
    className="flex shrink-0 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5">
    {tools.map(({ id, label, Icon }) => <button key={id} type="button" onClick={() => onOpenPanel?.(id)}
      aria-label={label} title={`Open ${label.toLowerCase()}`}
      className="inline-flex h-9 items-center gap-2 rounded-md px-2.5 text-[12px] text-slate-300 transition-colors hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-400">
      <Icon size={14} /><span className="overview-tool-label">{label}</span>
    </button>)}
  </nav>;
}
