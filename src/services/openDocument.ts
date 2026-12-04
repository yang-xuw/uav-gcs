import type { ParserDescriptor, SessionConfig } from '../models/session';
import { documentExtensions, isSessionArchivePath, parserForDocument } from '../models/sessionSource';
import { appendAppLog } from '../store/useAppLogStore';
import {
  type RecentDocumentKind,
  useRecentDocumentsStore,
} from '../store/useRecentDocumentsStore';
import { useSessionStore } from '../store/useSessionStore';
import { closeSession, connectSession, createSession } from './sessionActions';
import { openSessionArchivePath } from './SessionArchive';
import { inspectDocumentPath, listParsers } from './SessionBridge';

export interface OpenDocumentResult {
  sessionId: string;
  name: string;
  kind: RecentDocumentKind;
}

export async function availableDocumentParsers(): Promise<ParserDescriptor[]> {
  const current = useSessionStore.getState().parserDescriptors;
  if (current.length > 0) return current;
  const parsers = await listParsers();
  useSessionStore.getState().setParserDescriptors(parsers);
  return parsers;
}

function basename(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

export async function openDocumentPath(path: string, signal?: AbortSignal): Promise<OpenDocumentResult> {
  signal?.throwIfAborted();
  const parsers = await availableDocumentParsers();
  const kind = isSessionArchivePath(path) ? 'ugs' : parserForDocument(path, parsers)?.id;
  if (!kind) {
    throw new Error(`Unsupported file type. Supported: ${documentExtensions(parsers).map(extension => `.${extension}`).join(', ')}.`);
  }

  const pathInfo = await inspectDocumentPath(path);
  if (!pathInfo.exists || !pathInfo.isFile) {
    useRecentDocumentsStore.getState().removeDocument(path);
    throw new Error('The document no longer exists at this location. It was removed from Recent.');
  }

  const name = basename(path);
  signal?.throwIfAborted();
  if (kind === 'ugs') {
    const result = await openSessionArchivePath(path, signal);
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

  const cancel = () => { void closeSession(sessionId).catch(() => {}); };
  try {
    await createSession(config);
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    useSessionStore.getState().setActiveSession(sessionId);
    await connectSession(sessionId);
    signal?.throwIfAborted();
  } catch (caught) {
    try {
      await closeSession(sessionId);
    } catch {
      // Failed cleanup leaves the session visible for retry.
    }
    throw caught;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }

  useRecentDocumentsStore.getState().addDocument({ path, name, kind });
  appendAppLog({
    level: 'info',
    scope: kind,
    message: `Opened ${kind.toUpperCase()} file: ${name}`,
  });
  return { sessionId, name, kind };
}
