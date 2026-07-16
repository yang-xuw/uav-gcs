import type { DecodedMessageGroup } from '../../../store/useSessionStore';
import {
  computeMessageRate,
  formatMessageTimestamp,
} from './messageInspectorUtils';

interface Props {
  groups: DecodedMessageGroup[];
  selectedKey: string | null;
  effectiveNow: number;
  onSelect: (messageKey: string) => void;
}

export default function GenericMessageList({
  groups,
  selectedKey,
  effectiveNow,
  onSelect,
}: Props) {
  return (
    <div className="flex w-72 shrink-0 flex-col border-r border-slate-800">
      <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {groups.map((group) => {
          const selected = group.messageKey === selectedKey;
          const rate = computeMessageRate(group.recentTimestamps, effectiveNow);
          return (
            <div
              key={group.messageKey}
              onClick={() => onSelect(group.messageKey)}
              className={`cursor-pointer border-b border-l-2 border-slate-800/50 px-2 py-1.5 transition-colors ${
                selected
                  ? 'border-l-emerald-400 bg-slate-800'
                  : 'border-l-transparent hover:bg-slate-900'
              }`}
            >
              <div className="truncate font-mono text-[11px] text-slate-200">
                {group.messageName}
              </div>
              <div className="truncate text-[10px] text-slate-600">
                {group.messageKey}
              </div>
              <div className="mt-0.5 flex gap-3 text-[10px] tabular-nums">
                <span className="text-slate-500">{group.count.toLocaleString()}</span>
                <span className="text-cyan-500">{rate.toFixed(1)} Hz</span>
                <span className="text-slate-600">
                  {formatMessageTimestamp(group.lastSeenMs)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

