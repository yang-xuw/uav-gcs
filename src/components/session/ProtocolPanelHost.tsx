import { lazy, Suspense } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import { loadMavlinkFlightPanel } from './protocolPanelPreload';
import type { MavlinkToolPanelTabId } from './sessionPanelPreload';

const MavlinkFlightPanel = lazy(loadMavlinkFlightPanel);

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
  onOpenPanel?: (tab: MavlinkToolPanelTabId) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ProtocolPanelHost({ sessionId, onOpenPanel }: Props) {
  const caps = useSessionStore((s) => {
    const parserId = s.sessionsById[sessionId]?.parser.id;
    if (!parserId) return null;
    return s.parserDescriptors.find((descriptor) => descriptor.id === parserId)?.capabilities ?? null;
  });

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
          <MavlinkFlightPanel sessionId={sessionId} onOpenPanel={onOpenPanel} />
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
