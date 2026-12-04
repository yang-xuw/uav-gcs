import { useEffect } from 'react';
import { appendAppLog } from '../store/useAppLogStore';
import { useAppPreferencesStore } from '../store/useAppPreferencesStore';
import type { SessionRecoveryInfo } from '../models/session';
import { useRecoveryStore } from '../store/useRecoveryStore';
import { useSessionStore } from '../store/useSessionStore';
import { openSessionArchivePath, writeSessionArchive } from './SessionArchive';
import {
  clearSessionRecoveries,
  deleteSessionRecovery,
  listSessionRecoveries,
} from './SessionBridge';

const CLEAN_SHUTDOWN_KEY = 'uav-gcs-clean-shutdown-v1';
const SNAPSHOT_INTERVAL_MS = 60_000;

let initializationPromise: Promise<void> | null = null;
let snapshotInProgress = false;
const recoveryOperations = new Set<string>();

async function removeRecoveryEntry(sessionId: string): Promise<void> {
  await deleteSessionRecovery(sessionId);
  useRecoveryStore.getState().removeEntry(sessionId);
}

async function withRecoveryEntry<T>(sessionId: string, work: (entry: SessionRecoveryInfo) => Promise<T>): Promise<T> {
  const entry = useRecoveryStore.getState().entries.find(item => item.sessionId === sessionId);
  if (!entry) throw new Error('The recovery snapshot is no longer available.');
  if (recoveryOperations.has(sessionId)) throw new Error('The recovery snapshot is already in use.');
  recoveryOperations.add(sessionId);
  try {
    return await work(entry);
  } finally {
    recoveryOperations.delete(sessionId);
  }
}

export function discardSessionRecovery(
  sessionId: string, authorize?: (entry: SessionRecoveryInfo) => Promise<void>,
): Promise<void> {
  return withRecoveryEntry(sessionId, async entry => {
    await authorize?.(entry);
    await removeRecoveryEntry(sessionId);
  });
}

export function restoreSessionRecovery(sessionId: string, options: {
  signal?: AbortSignal;
  authorize?: (path: string) => Promise<string>;
  beforeConsume?: () => void;
} = {}) {
  return withRecoveryEntry(sessionId, async entry => {
    const path = options.authorize ? await options.authorize(entry.path) : entry.path;
    options.signal?.throwIfAborted();
    const result = await openSessionArchivePath(path, options.signal);
    options.signal?.throwIfAborted();
    options.beforeConsume?.();
    await removeRecoveryEntry(sessionId);
    return result;
  });
}

async function initializeRecovery() {
  const previousShutdownWasClean = window.localStorage.getItem(CLEAN_SHUTDOWN_KEY) !== 'false';
  window.localStorage.setItem(CLEAN_SHUTDOWN_KEY, 'false');

  try {
    if (previousShutdownWasClean) {
      await clearSessionRecoveries();
      useRecoveryStore.getState().setEntries([]);
      return;
    }
    useRecoveryStore.getState().setEntries(await listSessionRecoveries());
  } catch (caught) {
    useRecoveryStore.getState().setEntries([]);
    appendAppLog({
      level: 'warn',
      scope: 'recovery',
      message: `Could not inspect recovery snapshots: ${caught instanceof Error ? caught.message : String(caught)}`,
    });
  }
}

async function writeRecoverySnapshots() {
  if (snapshotInProgress) return;
  snapshotInProgress = true;
  try {
    const state = useSessionStore.getState();
    const liveSessionIds = state.sessionOrder.filter((sessionId) => {
      const config = state.sessionsById[sessionId];
      return config?.transport.kind !== 'file'
        && state.sessionStatusById[sessionId] === 'connected';
    });

    for (const sessionId of liveSessionIds) {
      try {
        await writeSessionArchive(sessionId, { recoverySessionId: sessionId });
      } catch (caught) {
        appendAppLog({
          level: 'warn',
          scope: `recovery:${sessionId}`,
          message: `Snapshot failed: ${caught instanceof Error ? caught.message : String(caught)}`,
        });
      }
    }
  } finally {
    snapshotInProgress = false;
  }
}

export function useSessionRecovery() {
  const enabled = useAppPreferencesStore(
    (state) => state.preferences.autoRecoveryEnabled,
  );

  useEffect(() => {
    if (!initializationPromise) initializationPromise = initializeRecovery();
    const markCleanShutdown = () => {
      window.localStorage.setItem(CLEAN_SHUTDOWN_KEY, 'true');
    };
    window.addEventListener('beforeunload', markCleanShutdown);
    return () => window.removeEventListener('beforeunload', markCleanShutdown);
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const interval = window.setInterval(() => {
      void writeRecoverySnapshots();
    }, SNAPSHOT_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [enabled]);
}
