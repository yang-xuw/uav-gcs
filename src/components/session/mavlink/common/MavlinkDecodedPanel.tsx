import MessageExportControl from '../../messages/MessageExportControl';
import { Pause, Play, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { EMPTY_DECODED_GROUPS, EMPTY_MAVLINK_PROTOCOL_STATS } from '../../../../store/session/defaults';
import type { MavlinkProtocolStats } from '../../../../store/session/mavlinkStats';
import { filterDecodedGroupsByPeer } from '../../../../store/session/peerFilters';
import { useSessionStore } from '../../../../store/useSessionStore';
import MessageInspectorContent from '../../messages/MessageInspectorContent';
import { useMessageInspector } from '../../messages/useMessageInspector';
import PanelEmptyState from '../../shared/PanelEmptyState';
import { PanelToolbar, PanelToolbarSpacer } from '../../shared/PanelToolbar';
import MavlinkMessageList from './MavlinkMessageList';
import MavlinkProtocolStatsPanel from './MavlinkProtocolStatsPanel';
import {
  buildFallbackMavlinkSources,
  countMavlinkSources,
  filterMavlinkStatsSources,
  matchesMavlinkMessageQuery,
} from './mavlinkInspectorUtils';

interface Props {
  sessionId: string;
}
export default function MavlinkDecodedPanel({ sessionId }: Props) {
  const unfilteredGroups = useSessionStore((state) => (
    state.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS
  ));
  const rawProtocolStats = useSessionStore((state) => (
    state.mavlinkProtocolStatsBySession[sessionId] ?? EMPTY_MAVLINK_PROTOCOL_STATS
  ));
  const selectedPeerId = useSessionStore((state) => (
    state.selectedPeerBySession[sessionId] ?? null
  ));
  const status = useSessionStore((state) => (
    state.sessionStatusById[sessionId] ?? 'idle'
  ));
  const clearDecodedGroups = useSessionStore((state) => state.clearDecodedGroups);
  const [statsSnapshot, setStatsSnapshot] = useState<MavlinkProtocolStats | null>(null);
  const rawGroups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );
  const inspector = useMessageInspector({ sessionId,
    rawGroups,
    matchesQuery: matchesMavlinkMessageQuery,
  });
  const protocolStats = statsSnapshot ?? rawProtocolStats;
  const sourceCount = useMemo(
    () => countMavlinkSources(inspector.groups),
    [inspector.groups],
  );
  const sourceRows = useMemo(() => {
    const statsSources = filterMavlinkStatsSources(protocolStats, selectedPeerId);
    return statsSources.length > 0
      ? statsSources
      : buildFallbackMavlinkSources(inspector.groups);
  }, [inspector.groups, protocolStats, selectedPeerId]);
  const isLive = status === 'connected' || status === 'ready';

  const togglePause = () => {
    setStatsSnapshot(inspector.paused ? null : rawProtocolStats);
    inspector.togglePause();
  };

  const clear = () => {
    clearDecodedGroups(sessionId, selectedPeerId);
    inspector.clearView();
    if (inspector.paused) setStatsSnapshot(EMPTY_MAVLINK_PROTOCOL_STATS);
  };

  let content;
  if (inspector.sortedGroups.length === 0) {
    content = (
      <PanelEmptyState>
        {isLive ? 'No MAVLink messages observed yet.' : 'Connect to inspect MAVLink messages.'}
      </PanelEmptyState>
    );
  } else if (inspector.hasQuery && inspector.filteredGroups.length === 0) {
    content = <PanelEmptyState>No matching MAVLink messages.</PanelEmptyState>;
  } else {
    content = (
      <MessageInspectorContent
        sidebar={(
          <MavlinkMessageList
            groups={inspector.filteredGroups}
            selectedKey={inspector.selectedGroup?.messageKey ?? null}
            effectiveNow={inspector.effectiveNow}
            onSelect={inspector.selectGroup}
          />
        )}
        selectedGroup={inspector.selectedGroup}
        effectiveNow={inspector.effectiveNow}
      />
    );
  }

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <PanelToolbar className="overflow-x-auto whitespace-nowrap">
        <span className="font-semibold text-slate-300">MAVLink Inspector</span>
        <span className="text-slate-500 tabular-nums">
          {inspector.sortedGroups.length} messages / {inspector.totalCount.toLocaleString()} packets
        </span>
        <span className="text-slate-500 tabular-nums">{sourceCount} sources</span>
        <input
          type="text"
          value={inspector.query}
          onChange={(event) => inspector.setQuery(event.target.value)}
          placeholder="Search message, field, source..."
          className="w-64 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
        />
        <PanelToolbarSpacer />
        <MessageExportControl sessionId={sessionId} groups={inspector.filteredGroups} selected={inspector.selectedGroup}
          pausedHistory={inspector.pausedHistory}  />
        <button
          type="button"
          onClick={togglePause}
          aria-label={inspector.paused ? 'Resume MAVLink inspector' : 'Pause MAVLink inspector'}
          aria-pressed={inspector.paused}
          title={inspector.paused ? 'Resume MAVLink inspector' : 'Pause MAVLink inspector'}
          className={`rounded px-1 py-0.5 transition-colors ${inspector.paused
            ? 'bg-amber-900/40 text-amber-300'
            : 'text-slate-500 hover:text-slate-300'
            }`}
        >
          {inspector.paused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <button
          type="button"
          onClick={clear}
          title="Clear decoded message history"
          className="flex h-6 items-center gap-1 rounded px-2 text-xs text-slate-500 transition-colors hover:text-red-400 focus-visible:outline focus-visible:outline-1 focus-visible:outline-red-400"
        >
          <Trash2 size={12} />
          <span>Clear</span>
        </button>
      </PanelToolbar>

      {sourceRows.length > 0 && <MavlinkProtocolStatsPanel sources={sourceRows} />}
      <div className="min-h-0 flex-1 overflow-hidden">{content}</div>
    </div>
  );
}
