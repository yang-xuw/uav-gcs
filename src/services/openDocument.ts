import { openSessionArchivePath } from './SessionArchive';
import {
  connectSession,
  createSession,
  inspectDocumentPath,
  removeSession,
  type SessionConfig,
} from './SessionBridge';
import { appendAppLog } from '../store/useAppLogStore';
import {
  type RecentDocumentKind,
  useRecentDocumentsStore,
} from '../store/useRecentDocumentsStore';
import { useSessionStore } from '../store/useSessionStore';

export interface OpenDocumentResult {
  sessionId: string;
  name: string;
  kind: RecentDocumentKind;
}

export function documentKind(path: string): RecentDocumentKind | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.ugs')) return 'ugs';
  if (lower.endsWith('.hlog')) return 'hlog';
  if (lower.endsWith('.ulg')) return 'ulg';
  return null;
}

function basename(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

export async function openDocumentPath(path: string): Promise<OpenDocumentResult> {
  const kind = documentKind(path);
  if (!kind) {
    throw new Error('Unsupported file type. Select a .ugs, .hlog, or .ulg file.');
  }

  const pathInfo = await inspectDocumentPath(path);
  if (!pathInfo.exists || !pathInfo.isFile) {
    useRecentDocumentsStore.getState().removeDocument(path);
    throw new Error('The document no longer exists at this location. It was removed from Recent.');
  }

  const name = basename(path);
  if (kind === 'ugs') {
    const result = await openSessionArchivePath(path);
    useRecentDocumentsStore.getState().addDocument({ path, name, kind });
    appendAppLog({
      level: 'info',
      scope: `session:${result.sessionId}`,
      message: `Opened UGS: ${result.name}`,
    });
    return { sessionId: result.sessionId, name: result.name, kind };
  }

  const sessionId = crypto.randomUUID();
  const config: SessionConfig = {
    id: sessionId,
    name,
    transport: { kind: 'file', path, readOnly: true },
    parser: { id: kind },
  };

  try {
    await createSession(config);
    useSessionStore.getState().addSession(config);
    useSessionStore.getState().setActiveSession(sessionId);
    useSessionStore.getState().setSessionStatusLocally(sessionId, 'loading');
    await connectSession(sessionId);
  } catch (caught) {
    useSessionStore.getState().removeSessionDef(sessionId);
    try {
      await removeSession(sessionId);
    } catch {
      // The backend session may not have been created yet.
    }
    throw caught;
  }

  useRecentDocumentsStore.getState().addDocument({ path, name, kind });
  appendAppLog({
    level: 'info',
    scope: kind,
    message: `Opened ${kind.toUpperCase()} file: ${name}`,
  });
  return { sessionId, name, kind };
}
