import { useEffect, useRef, useState } from 'react';
import type { MavlinkToolPanelTabId } from '../../../models/sessionWorkspace';
import { useSessionStore } from '../../../store/useSessionStore';
import AnchoredPopover from '../../ui/AnchoredPopover';
import FlightHud from './flight/FlightHud';
import FlightMap from './flight/FlightMap';
import './flight/flightOverview.css';
import FlightStatusBar, { type FlightDetailId } from './flight/FlightStatusBar';
import FlightStatusDetails from './flight/FlightStatusDetails';
import OverviewToolActions from './flight/OverviewToolActions';
import { useMavlinkFlightPanel } from './flight/useMavlinkFlightPanel';

interface Props {
  sessionId: string;
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

export default function MavlinkFlightPanel({ sessionId, onOpenPanel }: Props) {
  const showLiveTools = useSessionStore(state => state.sessionsById[sessionId]?.transport.kind !== 'file');
  const { flight, position, isLive } = useMavlinkFlightPanel(sessionId);
  const [selectedDetail, setSelectedDetail] = useState<FlightDetailId | null>(null);
  const detailAnchorRef = useRef<HTMLElement | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!selectedDetail) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element
        && event.target.closest('[aria-controls="flight-overview-detail"]')
      ) return;
      if (!detailRef.current?.contains(event.target as Node)) {
        setSelectedDetail(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedDetail(null);
        detailAnchorRef.current?.focus();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedDetail]);

  const selectDetail = (detail: FlightDetailId | null, anchor: HTMLButtonElement) => {
    detailAnchorRef.current = anchor;
    setSelectedDetail(detail);
  };

  return (
    <div className="flight-overview h-full min-h-0 overflow-y-auto bg-slate-950">
      <div className="flight-overview-content">
        <header>
          <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 text-xs text-slate-400">
              <span className={`h-1.5 w-1.5 rounded-full ${isLive ? 'bg-emerald-400' : 'bg-slate-600'}`} />
              {isLive ? 'Live telemetry' : 'Offline'}
            </span>
            <OverviewToolActions onOpenPanel={onOpenPanel} showLiveTools={showLiveTools} />
          </div>
          <FlightStatusBar
            flight={flight}
            isLive={isLive}
            selectedDetail={selectedDetail}
            onSelectDetail={selectDetail}
          />
        </header>

        <div className="flight-overview-panels">
          <FlightMap
            position={position}
            positionSelected={selectedDetail === 'position'}
            onInspectPosition={anchor => selectDetail(selectedDetail === 'position' ? null : 'position', anchor)}
          />
          <FlightHud roll={flight.roll} pitch={flight.pitch} heading={flight.heading} />
        </div>
      </div>
      <AnchoredPopover key={selectedDetail} open={selectedDetail !== null} anchorRef={detailAnchorRef} ref={detailRef}
        width={400} maxHeight={320} className="rounded-lg border border-slate-700 bg-slate-900 shadow-xl">
        {selectedDetail && <FlightStatusDetails detail={selectedDetail} flight={flight} isLive={isLive}
          onClose={() => { setSelectedDetail(null); detailAnchorRef.current?.focus(); }} />}
      </AnchoredPopover>
    </div>
  );
}
