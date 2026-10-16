import { useMemo } from 'react';
import { EMPTY_DECODED_GROUPS } from '../../../store/session/defaults';
import { filterDecodedGroupsByPeer } from '../../../store/session/peerFilters';
import { useSessionStore } from '../../../store/useSessionStore';
import PanelEmptyState from '../shared/PanelEmptyState';
import { PanelToolbar, PanelToolbarSpacer } from '../shared/PanelToolbar';
import GenericMessageList from './GenericMessageList';
import MessageInspectorContent from './MessageInspectorContent';
import { useMessageInspector } from './useMessageInspector';

interface Props {
  sessionId: string;
}

export default function GenericDecodedMessagesPanel({ sessionId }: Props) {
  const unfilteredGroups = useSessionStore((state) => (
    state.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS
  ));
  const selectedPeerId = useSessionStore((state) => (
    state.selectedPeerBySession[sessionId] ?? null
  ));
  const status = useSessionStore((state) => (
    state.sessionStatusById[sessionId] ?? 'idle'
  ));
  const capabilities = useSessionStore((state) => {
    const parserId = state.sessionsById[sessionId]?.parser.id;
    if (!parserId) return null;
    return state.parserDescriptors.find(
      (descriptor) => descriptor.id === parserId,
    )?.capabilities ?? null;
  });
  const clearDecodedGroups = useSessionStore((state) => state.clearDecodedGroups);
  const rawGroups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );
  const inspector = useMessageInspector({ rawGroups, trimQuery: false });
  const isLive = status === 'connected' || status === 'ready';
  const unsupported = capabilities === null || !capabilities.decodedView;

  const clear = () => {
    clearDecodedGroups(sessionId, selectedPeerId);
    inspector.clearView();
  };

  let content;
  if (unsupported) {
    content = <PanelEmptyState>This parser does not expose decoded messages.</PanelEmptyState>;
  } else if (inspector.sortedGroups.length === 0) {
    content = (
      <PanelEmptyState>
        {isLive ? 'No decoded messages observed yet.' : 'Connect to observe decoded messages.'}
      </PanelEmptyState>
    );
  } else if (inspector.hasQuery && inspector.filteredGroups.length === 0) {
    content = <PanelEmptyState>No matching decoded groups.</PanelEmptyState>;
  } else {
    content = (
      <MessageInspectorContent
        sidebar={(
          <GenericMessageList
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
      <PanelToolbar>
        <span className="text-slate-500 tabular-nums">
          {inspector.sortedGroups.length} groups / {inspector.totalCount.toLocaleString()} msgs
        </span>
        <input
          type="text"
          value={inspector.query}
          onChange={(event) => inspector.setQuery(event.target.value)}
          placeholder="Search..."
          className="w-40 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-200 focus:border-emerald-500 focus:outline-none"
        />
        <PanelToolbarSpacer />
        <button
          onClick={inspector.togglePause}
          className={`rounded px-2 py-0.5 text-[10px] ${inspector.paused
              ? 'bg-amber-900/40 text-amber-300'
              : 'text-slate-500 hover:text-slate-300'
            }`}
        >
          {inspector.paused ? 'Paused' : 'Pause'}
        </button>
        <button
          onClick={clear}
          className="px-2 py-0.5 text-[10px] text-slate-500 transition-colors hover:text-red-400"
        >
          Clear
        </button>
      </PanelToolbar>
      <div className="min-h-0 flex-1 overflow-hidden">{content}</div>
    </div>
  );
}
