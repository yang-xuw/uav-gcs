import { useState } from 'react';
import type { MavlinkToolPanelTabId } from '../../../models/sessionWorkspace';
import FlightHud from './flight/FlightHud';
import FlightMap from './flight/FlightMap';
import FlightStatusBar, { type FlightDetailId } from './flight/FlightStatusBar';
import FlightStatusDetails from './flight/FlightStatusDetails';
import FlightTelemetryPanel from './flight/FlightTelemetryPanel';
import OverviewToolActions from './flight/OverviewToolActions';
import { useMavlinkFlightPanel } from './flight/useMavlinkFlightPanel';

interface Props {
  sessionId: string;
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

export default function MavlinkFlightPanel({ sessionId, onOpenPanel }: Props) {
  const { flight, position, isLive } = useMavlinkFlightPanel(sessionId);
  const [selectedDetail, setSelectedDetail] = useState<FlightDetailId | null>(null);

  return (
    <div className="h-full overflow-y-auto bg-slate-950 [&::-webkit-scrollbar]:hidden">
      <div className="flex min-h-full flex-col gap-3 p-3">
        <header className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/80 shadow-sm shadow-black/20">
          <div className="flex min-h-9 items-center justify-between gap-3 border-b border-slate-800 px-2 pl-3">
            <span className="text-[10px] text-slate-600">Select a status to inspect its telemetry.</span>
            <OverviewToolActions onOpenPanel={onOpenPanel} />
          </div>
          <FlightStatusBar
            flight={flight}
            isLive={isLive}
            selectedDetail={selectedDetail}
            onSelectDetail={setSelectedDetail}
          />
          {selectedDetail && (
            <FlightStatusDetails
              detail={selectedDetail}
              flight={flight}
              isLive={isLive}
              onClose={() => setSelectedDetail(null)}
            />
          )}
        </header>

        <div className="grid min-h-[540px] flex-1 grid-cols-[minmax(0,1fr)_19rem] gap-3 max-[900px]:grid-cols-1">
          <FlightMap position={position} isLive={isLive} />
          <aside className="flex min-h-0 flex-col gap-3">
            <FlightHud
              roll={flight.roll}
              pitch={flight.pitch}
              heading={flight.heading}
            />
            <FlightTelemetryPanel flight={flight} />
          </aside>
        </div>
      </div>
    </div>
  );
}
