import { useEffect } from 'react';
import { buildSessionArchive } from './SessionArchive';
import {
  clearSessionRecoveries,
  listSessionRecoveries,
  saveSessionRecovery,
} from './SessionBridge';
import { appendAppLog } from '../store/useAppLogStore';
import { useAppPreferencesStore } from '../store/useAppPreferencesStore';
import { useRecoveryStore } from '../store/useRecoveryStore';
import { useSessionStore } from '../store/useSessionStore';

const CLEAN_SHUTDOWN_KEY = 'uav-gcs-clean-shutdown-v1';
const SNAPSHOT_INTERVAL_MS = 60_000;

let initializationPromise: Promise<void> | null = null;
let snapshotInProgress = false;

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
        await saveSessionRecovery(sessionId, JSON.stringify(buildSessionArchive(sessionId)));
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
