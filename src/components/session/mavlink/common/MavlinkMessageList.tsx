import type { DecodedMessageGroup } from '../../../../store/session/types';
import { messageJsonMenuItem } from '../../messages/messageCopyMenu';
import { openContextMenu } from '../../../../services/contextMenu';
import { useMessageRateDialog } from './telemetry/useMessageRateDialog';
import {
  computeMessageRate,
  formatMessageTimestamp,
} from '../../messages/messageInspectorUtils';
import {
  mavlinkMessageIdLabel,
  mavlinkSourceLabel,
} from './mavlinkInspectorUtils';

interface Props {
  groups: DecodedMessageGroup[];
  selectedKey: string | null;
  effectiveNow: number;
  onSelect: (messageKey: string) => void;
}

export default function MavlinkMessageList({
  groups,
  selectedKey,
  effectiveNow,
  onSelect,
}: Props) {
  const rateDialog = useMessageRateDialog();
  return (
    <>
    <div className="flex w-[30rem] shrink-0 flex-col border-r border-slate-800">
      <div className="grid grid-cols-[minmax(0,1fr)_3.5rem_4.5rem_4rem_5.5rem] gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs uppercase text-slate-500">
        <span>Message</span>
        <span>ID</span>
        <span>Source</span>
        <span>Hz</span>
        <span>Last</span>
      </div>
      <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {groups.map((group) => {
          const selected = group.messageKey === selectedKey;
          const rate = computeMessageRate(group.recentTimestamps, effectiveNow);
          return (
            <button
              key={group.messageKey}
              type="button"
              onClick={() => onSelect(group.messageKey)}
              onContextMenu={event => {
                const rate = rateDialog.menuItem(group.lastMessage);
                openContextMenu(event, event.currentTarget, [messageJsonMenuItem(group.lastMessage, 'Copy message JSON'), ...(rate ? [rate] : [])]);
              }}
              className={`grid w-full grid-cols-[minmax(0,1fr)_3.5rem_4.5rem_4rem_5.5rem] gap-2 border-b border-l-2 border-slate-800/60 px-3 py-2 text-left tabular-nums transition-colors ${selected
                ? 'border-l-emerald-400 bg-slate-800'
                : 'border-l-transparent hover:bg-slate-900'
                }`}
            >
              <span className="min-w-0">
                <span className="block truncate font-mono text-xs text-slate-200">
                  {group.messageName}
                </span>
                <span className="block truncate text-xs text-slate-600">
                  {group.count.toLocaleString()} packets
                </span>
              </span>
              <span className="self-center font-mono text-xs text-slate-400">
                {mavlinkMessageIdLabel(group)}
              </span>
              <span className="self-center font-mono text-xs text-cyan-400">
                {mavlinkSourceLabel(group)}
              </span>
              <span className="self-center font-mono text-xs text-slate-400">
                {rate.toFixed(1)}
              </span>
              <span className="self-center font-mono text-xs text-slate-500">
                {formatMessageTimestamp(group.lastSeenMs)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
    {rateDialog.dialog}
    </>
  );
}
