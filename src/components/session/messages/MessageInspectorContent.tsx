import type { ReactNode } from 'react';
import type { DecodedMessageGroup } from '../../../store/useSessionStore';
import DecodedMessageDetail from '../DecodedMessageDetail';
import { computeMessageRate } from './messageInspectorUtils';

interface Props {
  sidebar: ReactNode;
  selectedGroup: DecodedMessageGroup | null;
  effectiveNow: number;
}

export default function MessageInspectorContent({
  sidebar,
  selectedGroup,
  effectiveNow,
}: Props) {
  const selectedRate = selectedGroup
    ? computeMessageRate(selectedGroup.recentTimestamps, effectiveNow)
    : 0;

  return (
    <div className="flex h-full min-w-0">
      {sidebar}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-hidden">
          <DecodedMessageDetail
            group={selectedGroup}
            displayedRateHz={selectedRate}
          />
        </div>
      </div>
    </div>
  );
}

