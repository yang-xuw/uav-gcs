import { Suspense } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import type { MavlinkToolPanelTabId } from '../../models/sessionWorkspace';
import { getProtocolPanelDescriptor } from './workspace/sessionPanelRegistry';
import PanelEmptyState from './shared/PanelEmptyState';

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
      <PanelEmptyState>
        This parser does not expose a protocol-specific panel.
      </PanelEmptyState>
    );
  }

  const panel = getProtocolPanelDescriptor(panelId);
  if (!panel) {
    return (
      <PanelEmptyState>
        Unknown protocol panel: {panelId}
      </PanelEmptyState>
    );
  }

  const Panel = panel.Component;

  return (
    <Suspense
      fallback={
        <PanelEmptyState>
          Loading protocol panel...
        </PanelEmptyState>
      }
    >
      <Panel sessionId={sessionId} onOpenPanel={onOpenPanel} />
    </Suspense>
  );
}
