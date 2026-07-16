import { Suspense } from 'react';
import type {
  MavlinkToolPanelTabId,
  SessionPanelTabId,
} from '../../../models/sessionWorkspace';
import PanelErrorBoundary from '../PanelErrorBoundary';
import PanelEmptyState from '../shared/PanelEmptyState';
import { getSessionPanelDescriptor } from './sessionPanelRegistry';

interface Props {
  sessionId: string;
  activePanel: SessionPanelTabId;
  onOpenDynamicPanel: (panel: MavlinkToolPanelTabId) => void;
}

export default function SessionPanelHost({
  sessionId,
  activePanel,
  onOpenDynamicPanel,
}: Props) {
  const panel = getSessionPanelDescriptor(activePanel);
  const Panel = panel.Component;

  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <PanelErrorBoundary
        key={`${sessionId}:${activePanel}`}
        fallbackLabel="This panel crashed. Switch tabs or reselect the session."
      >
        <Suspense
          fallback={(
            <PanelEmptyState>
              Loading panel...
            </PanelEmptyState>
          )}
        >
          <Panel sessionId={sessionId} onOpenPanel={onOpenDynamicPanel} />
        </Suspense>
      </PanelErrorBoundary>
    </div>
  );
}
