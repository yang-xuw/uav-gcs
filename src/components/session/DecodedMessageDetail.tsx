import type { DecodedMessageGroup } from '../../store/session/types';
import DecodedMessageFields from './messages/DecodedMessageFields';
import MessageDetailStats from './messages/MessageDetailStats';
import { displayMessageName, formatMessageTimestamp } from './messages/messageInspectorUtils';
import { useMessageContextMenu } from './messages/useMessageContextMenu';

interface Props {
  group: DecodedMessageGroup | null;
  displayedRateHz: number;
  live?: boolean;
}

export default function DecodedMessageDetail({ group, displayedRateHz, live = true }: Props) {
  const { onContextMenu, plotDialog } = useMessageContextMenu(group?.lastMessage ?? null);
  if (!group) return <div className="flex h-full items-center justify-center text-xs text-slate-500">Select a message to inspect</div>;
  const recordedRate = group.lastMessage.meta?.rateHz;
  const snapshotRate = typeof recordedRate === 'number' && Number.isFinite(recordedRate)
    ? recordedRate : group.recentTimestamps.length > 1 ? displayedRateHz : null;
  return <div onContextMenu={onContextMenu} className="h-full overflow-y-auto p-3">
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <h3 className="text-sm font-semibold text-slate-200">{displayMessageName(group.messageName)}</h3>
      {!live && <span className="ml-auto text-xs text-slate-500">Snapshot · latest recorded value</span>}
    </div>
    <MessageDetailStats
      count={group.count}
      rateHz={live ? displayedRateHz : snapshotRate}
      timestamp={formatMessageTimestamp(group.lastSeenMs)}
    />
    <DecodedMessageFields message={group.lastMessage} />
    {plotDialog}
  </div>;
}
