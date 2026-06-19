import { lazy, Suspense } from 'react';
import { selectActiveCapabilities } from '../../store/useSessionStore';
import { useSessionStore } from '../../store/useSessionStore';

const MavlinkFlightPanel = lazy(() => import('./mavlink/MavlinkFlightPanel'));

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ProtocolPanelHost({ sessionId }: Props) {
  const caps = useSessionStore(selectActiveCapabilities);

  const panelId = caps?.protocolPanel ?? null;

  if (!panelId) {
    return (
      <div className="flex items-center justify-center h-full text-xs text-slate-600">
        This parser does not expose a protocol-specific panel.
      </div>
    );
  }

  switch (panelId) {
    case 'mavlink-flight':
      return (
        <Suspense
          fallback={
            <div className="flex items-center justify-center h-full text-xs text-slate-600">
              Loading protocol panel...
            </div>
          }
        >
          <MavlinkFlightPanel sessionId={sessionId} />
        </Suspense>
      );
    default:
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          Unknown protocol panel: {panelId}
        </div>
      );
  }
}
