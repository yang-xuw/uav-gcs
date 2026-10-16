import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionLogEntry } from '../../../models/session';
import { EMPTY_LOGS } from '../../../store/session/defaults';
import { filterLogsByPeer } from '../../../store/session/peerFilters';
import { useSessionStore } from '../../../store/useSessionStore';

export function useSessionLogPanel(sessionId: string) {
  const allLogs = useSessionStore((state) => (
    state.logsBySession[sessionId] ?? EMPTY_LOGS
  ));
  const selectedPeerId = useSessionStore((state) => (
    state.selectedPeerBySession[sessionId] ?? null
  ));
  const status = useSessionStore((state) => (
    state.sessionStatusById[sessionId] ?? 'idle'
  ));
  const clearLogs = useSessionStore((state) => state.clearLogs);

  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [snapshot, setSnapshot] = useState<SessionLogEntry[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const logs = useMemo(
    () => filterLogsByPeer(allLogs, selectedPeerId),
    [allLogs, selectedPeerId],
  );
  const entries = snapshot ?? logs;

  useEffect(() => {
    const list = listRef.current;
    if (!list || !autoScroll || paused) return;
    list.scrollTop = list.scrollHeight;
  }, [autoScroll, entries.length, paused]);

  const togglePause = () => {
    if (paused) {
      setPaused(false);
      setSnapshot(null);
      return;
    }

    setSnapshot(logs);
    setPaused(true);
  };

  const clear = () => {
    clearLogs(sessionId, selectedPeerId);
    if (paused) setSnapshot([]);
  };

  return {
    entries,
    listRef,
    paused,
    autoScroll,
    isLive: status === 'connected' || status === 'ready',
    togglePause,
    toggleAutoScroll: () => setAutoScroll((value) => !value),
    clear,
  };
}

