/** Application-level session operations. Components own dialogs/toasts only. */
import type { SessionConfig } from '../models/session';
import { isSessionArchiveConfig } from '../models/sessionSource';
import { useSessionStore } from '../store/useSessionStore';
import { refreshMemoryBudget } from './memoryBudget';
import * as bridge from './SessionBridge';

const operations = new Map<string, symbol>();
const closing = new Map<string, Promise<void>>();

function beginOperation(sessionId: string): () => boolean {
  const token = Symbol(sessionId);
  operations.set(sessionId, token);
  return () => operations.get(sessionId) === token && !!useSessionStore.getState().sessionsById[sessionId];
}

function requireNotClosing(sessionId: string): void {
  if (closing.has(sessionId)) throw new Error(`Session ${sessionId} is closing`);
}

function reportFailure(sessionId: string, error: unknown): void {
  useSessionStore.getState().applySessionStatus({
    sessionId, status: 'error', message: error instanceof Error ? error.message : String(error),
  });
}

export async function createSession(config: SessionConfig): Promise<void> {
  await bridge.createSession(config);
  useSessionStore.getState().addSession(config);
}

export async function updateSession(config: SessionConfig): Promise<void> {
  requireNotClosing(config.id);
  const current = beginOperation(config.id);
  await bridge.updateSession(config);
  if (current()) useSessionStore.getState().replaceSession(config);
}

export async function connectSession(sessionId: string): Promise<void> {
  requireNotClosing(sessionId);
  const store = useSessionStore.getState();
  const config = store.sessionsById[sessionId];
  if (!config) throw new Error(`Session ${sessionId} does not exist`);
  if (isSessionArchiveConfig(config)) throw new Error('Archives do not have a live connection');
  const current = beginOperation(sessionId);
  store.setSessionWorkspaceError(sessionId, null);
  store.setSessionStatusLocally(sessionId, config.transport.kind === 'file' ? 'loading' : 'connecting');
  try {
    await refreshMemoryBudget(true);
    if (!current()) return;
    await bridge.connectSession(sessionId);
  } catch (error) {
    if (current()) reportFailure(sessionId, error);
    throw error;
  }
}

export async function disconnectSession(sessionId: string): Promise<void> {
  const store = useSessionStore.getState();
  const config = store.sessionsById[sessionId];
  if (!config || isSessionArchiveConfig(config)) return;
  const current = beginOperation(sessionId);
  store.setSessionWorkspaceError(sessionId, null);
  store.setSessionStatusLocally(sessionId, 'disconnecting');
  try {
    await bridge.disconnectSession(sessionId);
    // An already-stopped worker emits no event; the command still confirms idle.
    if (current()) useSessionStore.getState().applySessionStatus({ sessionId, status: 'idle' });
  } catch (error) {
    if (current()) reportFailure(sessionId, error);
    throw error;
  }
}

export async function closeSession(sessionId: string): Promise<void> {
  const pending = closing.get(sessionId);
  if (pending) return pending;
  const config = useSessionStore.getState().sessionsById[sessionId];
  if (!config) return;
  const task = (async () => {
    if (!isSessionArchiveConfig(config)) {
      await disconnectSession(sessionId);
      await bridge.removeSession(sessionId);
    }
    // Keep the resource visible if backend cleanup fails, so the user can retry.
    useSessionStore.getState().removeSessionDef(sessionId);
    operations.delete(sessionId);
  })();
  closing.set(sessionId, task);
  try { await task; }
  finally { closing.delete(sessionId); }
}
