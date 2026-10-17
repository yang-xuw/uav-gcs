import type { MouseEvent } from 'react';
import type { DecodedMessageGroup } from '../../../store/session/types';
import {
  computeMessageRate,
  displayMessageName,
  formatMessageTimestamp,
} from './messageInspectorUtils';

interface Props {
  groups: DecodedMessageGroup[];
  selectedKey: string | null;
  effectiveNow: number;
  onSelect: (messageKey: string) => void;
  onMessageContextMenu: (event: MouseEvent<HTMLElement>, group: DecodedMessageGroup) => void;
  live: boolean;
}

export default function GenericMessageList({
  groups,
  selectedKey,
  effectiveNow,
  onSelect,
  onMessageContextMenu,
  live,
}: Props) {
  return (
    <div className="flex w-64 max-w-[40%] shrink-0 flex-col border-r border-slate-800">
      <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {groups.map((group) => {
          const selected = group.messageKey === selectedKey;
          const rate = computeMessageRate(group.recentTimestamps, effectiveNow);
          const name = displayMessageName(group.messageName);
          const system = group.lastMessage.meta?.systemId;
          const component = group.lastMessage.meta?.componentId;
          const source = [group.lastMessage.peerAddr, typeof system === 'number' ? `System ${system} · Component ${component ?? 0}` : null].filter(Boolean).join(' · ');
          return (
            <button type="button" aria-pressed={selected} aria-label={`${name}, ${group.count.toLocaleString()} messages${source ? `, ${source}` : ''}`}
              key={group.messageKey}
              onClick={() => onSelect(group.messageKey)}
              onContextMenu={event => onMessageContextMenu(event, group)}
              className={`w-full border-b border-l-2 border-slate-800/50 px-3 py-2 text-left transition-colors ${selected
                ? 'border-l-emerald-400 bg-slate-800'
                : 'border-l-transparent hover:bg-slate-900'
                }`}
            >
              <div className="flex items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-mono text-slate-200" title={name}>{name}</span>
                <span className="shrink-0 font-mono tabular-nums text-slate-400" title="Message count">{group.count.toLocaleString()}</span>
              </div>
              {source && <div className="mt-1 truncate text-2xs text-slate-500">{source}</div>}
              {live && <div className="mt-1 flex gap-3 text-2xs tabular-nums">
                <span className="text-cyan-500">{rate.toFixed(1)} Hz</span>
                <span className="text-slate-600">
                  {formatMessageTimestamp(group.lastSeenMs)}
                </span>
              </div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
