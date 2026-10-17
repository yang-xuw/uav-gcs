import { useEffect, useRef, useState } from 'react';
import type { MavlinkToolPanelTabId } from '../../../models/sessionWorkspace';
import { useSessionStore } from '../../../store/useSessionStore';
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
  const showShell = useSessionStore(state => state.sessionsById[sessionId]?.transport.kind !== 'file');
  const { flight, position, isLive } = useMavlinkFlightPanel(sessionId);
  const [selectedDetail, setSelectedDetail] = useState<FlightDetailId | null>(null);
  const statusAreaRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!selectedDetail) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element
        && event.target.closest('[aria-controls="flight-overview-detail"]')
      ) return;
      if (!statusAreaRef.current?.contains(event.target as Node)) {
        setSelectedDetail(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedDetail(null);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedDetail]);

  const selectDetail = (detail: FlightDetailId) => {
    setSelectedDetail((current) => current === detail ? null : detail);
  };

  return (
    <div className="h-full min-h-0 overflow-hidden bg-slate-950">
      <div className="flex h-full min-h-0 flex-col">
        <header
          ref={statusAreaRef}
          className="relative z-[600] flex min-h-[60px] shrink-0 items-center gap-2 border-b border-slate-800 bg-slate-900/85 px-3 backdrop-blur-sm"
        >
          <FlightStatusBar
            flight={flight}
            isLive={isLive}
            selectedDetail={selectedDetail}
            onSelectDetail={(detail) => setSelectedDetail(detail)}
          />
          <div className="h-6 w-px shrink-0 bg-slate-800" aria-hidden="true" />
          <div className="shrink-0">
            <OverviewToolActions onOpenPanel={onOpenPanel} showShell={showShell} />
          </div>
          {selectedDetail && (
            <FlightStatusDetails
              detail={selectedDetail}
              flight={flight}
              isLive={isLive}
              onClose={() => setSelectedDetail(null)}
            />
          )}
        </header>

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_18.5rem] gap-px bg-slate-800 max-[920px]:block max-[920px]:overflow-y-auto">
          <FlightMap
            position={position}
            isLive={isLive}
            positionSelected={selectedDetail === 'position'}
            onInspectPosition={() => selectDetail('position')}
          />
          <aside className="flex min-h-0 flex-col bg-slate-950 max-[920px]:grid max-[920px]:grid-cols-2 max-[680px]:grid-cols-1">
            <FlightHud
              roll={flight.roll}
              pitch={flight.pitch}
              heading={flight.heading}
            />
            <FlightTelemetryPanel
              flight={flight}
              selectedDetail={selectedDetail}
              onSelectDetail={selectDetail}
            />
          </aside>
        </div>
      </div>
    </div>
  );
}
