import { useEffect, useMemo, useState } from 'react';
import { RATE_DECAY_REFRESH_MS } from '../../../store/session/defaults';
import type { DecodedMessageGroup } from '../../../store/session/types';
import {
  matchesGenericMessageQuery,
  sortMessageGroups,
} from './messageInspectorUtils';

interface Options {
  rawGroups: Record<string, DecodedMessageGroup>;
  matchesQuery?: (group: DecodedMessageGroup, query: string) => boolean;
  trimQuery?: boolean;
  live?: boolean;
  selectedKey?: string | null;
  onSelect?: (messageKey: string) => void;
}

export function useMessageInspector({
  rawGroups,
  matchesQuery = matchesGenericMessageQuery,
  trimQuery = true,
  live = true,
  selectedKey: controlledKey,
  onSelect,
}: Options) {
  const [query, setQuery] = useState('');
  const [localSelectedKey, setSelectedKey] = useState<string | null>(null);
  const selectedKey = controlledKey === undefined ? localSelectedKey : controlledKey;
  const [paused, setPaused] = useState(false);
  const [snapshot, setSnapshot] = useState<Record<string, DecodedMessageGroup> | null>(null);
  const [captureTimeMs, setCaptureTimeMs] = useState(0);
  const [liveNow, setLiveNow] = useState(0);

  useEffect(() => {
    if (paused || !live) return undefined;
    const intervalId = window.setInterval(
      () => setLiveNow(Date.now()),
      RATE_DECAY_REFRESH_MS,
    );
    return () => window.clearInterval(intervalId);
  }, [paused, live]);

  const latestMessageTimeMs = useMemo(
    () => Object.values(rawGroups).reduce(
      (latest, group) => Math.max(latest, group.lastMessage.timestampMs),
      0,
    ),
    [rawGroups],
  );
  const groups = snapshot ?? rawGroups;
  const effectiveNow = snapshot ? captureTimeMs : liveNow || latestMessageTimeMs;
  const sortedGroups = useMemo(() => sortMessageGroups(groups), [groups]);
  const hasQuery = query.trim().length > 0;
  const normalizedQuery = hasQuery
    ? (trimQuery ? query.trim() : query).toLowerCase()
    : '';
  const filteredGroups = useMemo(
    () => normalizedQuery
      ? sortedGroups.filter((group) => matchesQuery(group, normalizedQuery))
      : sortedGroups,
    [matchesQuery, normalizedQuery, sortedGroups],
  );
  const selectedGroup = useMemo(() => {
    if (
      selectedKey
      && filteredGroups.some((group) => group.messageKey === selectedKey)
    ) {
      return groups[selectedKey] ?? null;
    }
    return filteredGroups[0] ?? null;
  }, [filteredGroups, groups, selectedKey]);
  const totalCount = useMemo(
    () => Object.values(groups).reduce((sum, group) => sum + group.count, 0),
    [groups],
  );

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      setSnapshot(null);
      setCaptureTimeMs(0);
      return;
    }

    setSnapshot(rawGroups);
    setCaptureTimeMs(liveNow || latestMessageTimeMs);
    setPaused(true);
  };

  const clearView = () => {
    setSelectedKey(null);
    if (paused) setSnapshot({});
  };

  return {
    query,
    setQuery,
    paused,
    groups,
    sortedGroups,
    filteredGroups,
    selectedGroup,
    effectiveNow,
    totalCount,
    hasQuery,
    selectGroup: onSelect ?? setSelectedKey,
    togglePause,
    clearView,
  };
}
