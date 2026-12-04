import MessageExportControl from './MessageExportControl';
import { useCallback, useMemo, useRef, type MouseEvent } from 'react';
import type { SessionMessageQueryResponse } from '../../../models/session';
import { sessionSourceKind } from '../../../models/sessionSource';
import { EMPTY_DECODED_GROUPS } from '../../../store/session/defaults';
import { filterDecodedGroupsByPeer } from '../../../store/session/peerFilters';
import type { DecodedMessageGroup } from '../../../store/session/types';
import { useSessionStore } from '../../../store/useSessionStore';
import PanelEmptyState from '../shared/PanelEmptyState';
import { PanelToolbar, PanelToolbarSpacer } from '../shared/PanelToolbar';
import GenericMessageList from './GenericMessageList';
import LogMessageDetail from './LogMessageDetail';
import MessageInspectorContent from './MessageInspectorContent';
import { openMessageCopyMenu } from './messageCopyMenu';
import { useMessageInspector } from './useMessageInspector';
import AnalysisMenu from '../analysis/AnalysisMenu';
import { useSessionAnalysis } from '../analysis/useSessionAnalysis';

interface Props {
  sessionId: string;
}

export default function GenericDecodedMessagesPanel({ sessionId }: Props) {
  const { analysis } = useSessionAnalysis(sessionId);
  const source = useSessionStore(state => state.sessionsById[sessionId] ? sessionSourceKind(state.sessionsById[sessionId]) : 'live');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const selectedKey = useSessionStore(state => state.messageInspectorBySession[sessionId]?.selectedKey ?? null);
  const updateView = useSessionStore(state => state.updateMessageInspector);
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
  const live = source === 'live';
  const inspector = useMessageInspector({ sessionId, rawGroups, trimQuery: false, live, selectedKey, onSelect: key => updateView(sessionId, { selectedKey: key }) });
  const isLive = status === 'connected' || status === 'ready';
  const unsupported = capabilities === null || !capabilities.decodedView;
  const hasHistory = source === 'log-file' && capabilities?.messageHistory;
  const displayedRecord = useRef<SessionMessageQueryResponse | null>(null);
  const onRecordChange = useCallback((record: SessionMessageQueryResponse | null) => { displayedRecord.current = record; }, []);
  const onMessageContextMenu = (event: MouseEvent<HTMLElement>, group: DecodedMessageGroup) => {
    if (!hasHistory) {
      openMessageCopyMenu(event, group.lastMessage);
      return;
    }
    const record = displayedRecord.current;
    if (status === 'ready' && record?.message.messageKey === group.messageKey) {
      openMessageCopyMenu(event, record.message);
      return;
    }
    const view = useSessionStore.getState().messageInspectorBySession[sessionId];
    const position = record ? { timestampUs: record.timestampUs }
      : view?.recordMessageKey === group.messageKey && view.recordIndex !== undefined ? { recordIndex: view.recordIndex }
        : view?.timestampUs !== undefined ? { timestampUs: view.timestampUs } : { recordIndex: 0 };
    openMessageCopyMenu(event, { sessionId, generation, messageKey: group.messageKey, ...position }, status === 'ready');
  };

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
        {live ? (isLive ? 'No decoded messages observed yet.' : 'Connect to observe decoded messages.') : status === 'loading' ? 'Loading log…' : 'No decoded messages in this log.'}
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
            onMessageContextMenu={onMessageContextMenu}
            live={live}
          />
        )}
        selectedGroup={inspector.selectedGroup}
        effectiveNow={inspector.effectiveNow}
        live={live}
        detail={hasHistory && inspector.selectedGroup
          ? <LogMessageDetail key={JSON.stringify([sessionId, generation, inspector.selectedGroup.messageKey])}
            sessionId={sessionId} generation={generation} group={inspector.selectedGroup} ready={status === 'ready'} onRecordChange={onRecordChange} />
          : undefined}
      />
    );
  }

  return (
    <div className="flex h-full flex-col bg-slate-950">
      <PanelToolbar className="overflow-x-auto whitespace-nowrap">
        <span className="text-slate-500 tabular-nums">
          {inspector.sortedGroups.length} types · {inspector.totalCount.toLocaleString()} messages
        </span>
        <input
          type="text"
          value={inspector.query}
          onChange={(event) => inspector.setQuery(event.target.value)}
          placeholder="Search..."
          aria-label="Search messages"
          className="w-40 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
        />
        <PanelToolbarSpacer />
        <MessageExportControl sessionId={sessionId} groups={inspector.filteredGroups} selected={inspector.selectedGroup}
          pausedHistory={inspector.pausedHistory} fileHistory={hasHistory} disabled={unsupported || (hasHistory && status !== 'ready')} />
        {hasHistory && <AnalysisMenu analysis={analysis} />}
        {live && <button
          onClick={inspector.togglePause}
          className={`rounded px-2 py-0.5 text-xs ${inspector.paused
            ? 'bg-amber-900/40 text-amber-300'
            : 'text-slate-500 hover:text-slate-300'
            }`}
        >
          {inspector.paused ? 'Paused' : 'Pause'}
        </button>}
        {live && <button
          onClick={clear}
          className="px-2 py-0.5 text-xs text-slate-500 transition-colors hover:text-red-400"
        >
          Clear
        </button>}
      </PanelToolbar>
      <div className="min-h-0 flex-1 overflow-hidden">{content}</div>
    </div>
  );
}
