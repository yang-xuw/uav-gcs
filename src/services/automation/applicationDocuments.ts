import { documentExtensions, sessionSourceKind } from '../../models/sessionSource';
import { appendAppLog } from '../../store/useAppLogStore';
import { useRecentDocumentsStore } from '../../store/useRecentDocumentsStore';
import { useRecoveryStore } from '../../store/useRecoveryStore';
import { useSessionStore } from '../../store/useSessionStore';
import { availableDocumentParsers, openDocumentPath } from '../openDocument';
import { writeSessionArchive } from '../SessionArchive';
import { inspectDocumentPath } from '../SessionBridge';
import { closeSession, connectSession, disconnectSession } from '../sessionActions';
import { discardSessionRecovery, restoreSessionRecovery } from '../useSessionRecovery';
import {
  type ApplicationTarget, applicationTool, booleanArg, boundedPage, currentSessionTarget, enumArg, identifier, pageProperties, pathProperty,
  readSessionTarget, sessionProperties, sessionRequired, stringArg,
} from './applicationArguments';
import { sessionSummary } from './applicationConnections';
import { requireExtension, writeAuthorizedOutput } from './applicationFiles';
import { finishIncompleteTask, waitForState } from './jobs';
import type { AutomationContext, AutomationTaskContext, AutomationTool } from './types';

const documentKinds = ['open', 'recent', 'recovery'] as const;

async function authorizeDocumentPath(path: string, context: AutomationContext): Promise<string> {
  const extensions = documentExtensions(await availableDocumentParsers());
  requireExtension(path, extensions);
  const authorized = await context.authorizePath(path, 'read');
  requireExtension(authorized, extensions);
  return authorized;
}

function selectOpenedDocument(context: AutomationContext, sessionId: string): void {
  context.selectSection('logs');
  useSessionStore.getState().setActiveSession(sessionId);
}

async function loadDocument(target: ApplicationTarget, path: string, task: AutomationTaskContext) {
  const { sessionId, generation, config } = target;
  try {
    task.update({ phase: 'loading', sessionId });
    await connectSession(sessionId, path);
    const loaded = await waitForState(useSessionStore, state => {
      if (state.sessionsById[sessionId] !== config) throw new Error('The document session changed while loading.');
      const status = state.sessionStatusById[sessionId];
      if (status === 'error' || status === 'idle' || status === 'disconnecting') {
        throw new Error(state.sessionStatusMessageById[sessionId] ?? 'The document stopped loading.');
      }
      if (status === 'ready' && (state.sessionGenerationById[sessionId] ?? 0) > generation) return sessionSummary(state, config);
    }, task.signal, 10 * 60 * 1000);
    if (loaded.statusMessage === 'partial') finishIncompleteTask('partial', loaded, 'The document contains a readable prefix.');
    return loaded;
  } catch (error) {
    const state = useSessionStore.getState();
    if (task.signal.aborted && state.sessionsById[sessionId] === config && state.sessionStatusById[sessionId] === 'loading') {
      await disconnectSession(sessionId).catch(caught =>
        finishIncompleteTask('unconfirmed', { sessionId }, `Could not stop loading: ${String(caught)}`));
    }
    throw error;
  }
}

export const applicationDocuments: AutomationTool[] = [
  applicationTool('document_list', 'data', 'List open log and archive sessions, recent documents, or crash recovery snapshots.',
    { ...pageProperties, kind: { enum: documentKinds } }, ['kind'], args => {
      const kind = enumArg(args, 'kind', documentKinds);
      if (kind === 'recent') return { kind, ...boundedPage(useRecentDocumentsStore.getState().documents, args, document => document) };
      if (kind === 'recovery') {
        const { entries, loading } = useRecoveryStore.getState();
        return { kind, loading, ...boundedPage(entries, args, entry => entry) };
      }
      const state = useSessionStore.getState();
      const configs = state.sessionOrder.map(id => state.sessionsById[id]).filter(config => config?.transport.kind === 'file');
      return { kind, ...boundedPage(configs, args, config => sessionSummary(state, config)) };
    }),

  applicationTool('document_inspect', 'data', 'Validate a readable log or UGS file in a directory approved for this client. Missing or inaccessible files return an error.',
    { path: pathProperty }, ['path'], async (args, context) => {
      const path = await authorizeDocumentPath(stringArg(args, 'path'), context);
      context.signal.throwIfAborted();
      return { path, ...await inspectDocumentPath(path) };
    }),

  applicationTool('document_open', 'data', 'Open a supported ULG, HLOG, HLG or UGS read-only document from an approved directory and wait for loading.',
    { path: pathProperty }, ['path'], (args, context) => {
      const requestedPath = stringArg(args, 'path');
      return context.startTask('Open document', async task => {
        const path = await authorizeDocumentPath(requestedPath, context);
        task.signal.throwIfAborted();
        const result = await openDocumentPath(path, task.signal);
        const { sessionId, kind } = result;
        task.update({ phase: 'loading', sessionId, kind });
        selectOpenedDocument(context, sessionId);
        try {
          const opened = await waitForState(useSessionStore, state => {
            const config = state.sessionsById[sessionId];
            if (!config) throw new Error('The document was closed while opening.');
            const status = state.sessionStatusById[sessionId];
            if (status === 'error' || status === 'idle' || status === 'disconnecting') {
              throw new Error(state.sessionStatusMessageById[sessionId] ?? 'The document stopped loading.');
            }
            if (status === 'ready') return { ...sessionSummary(state, config), kind };
          }, task.signal, 10 * 60 * 1000);
          if (opened.statusMessage === 'partial') finishIncompleteTask('partial', opened, 'The document contains a readable prefix.');
          return opened;
        } catch (error) {
          if (task.signal.aborted) await closeSession(sessionId).catch(caught => appendAppLog({
            level: 'warn', scope: `session:${sessionId}`, message: `Could not close cancelled document: ${String(caught)}`,
          }));
          throw error;
        }
      });
    }),

  applicationTool('document_close', 'data', 'Close an open log or UGS session and release its retained data.',
    sessionProperties, sessionRequired, (args, context) => {
      const target = readSessionTarget(args);
      if (sessionSourceKind(target.config) === 'live') throw new Error('Choose a log or archive session.');
      const { sessionId, generation, config } = target;
      return context.startTask(`Close document ${config.name}`, async task => {
        currentSessionTarget(target);
        task.setCancellable(false);
        await closeSession(sessionId);
        return { sessionId, generation, closed: true };
      });
    }),

  applicationTool('document_set_loaded', 'data', 'Load or unload a source log within the same session. Unloading keeps the workspace entry. UGS is a snapshot and uses document_open and document_close.',
    { ...sessionProperties, loaded: { type: 'boolean' } }, [...sessionRequired, 'loaded'], (args, context) => {
      const target = readSessionTarget(args);
      const { sessionId, config } = target;
      if (config.transport.kind !== 'file' || sessionSourceKind(config) !== 'log-file') throw new Error('Choose an original log file session.');
      const path = config.transport.path;
      const loaded = booleanArg(args, 'loaded');
      return context.startTask(loaded ? 'Load source log' : 'Unload source log', async task => {
        const authorizedPath = loaded ? await authorizeDocumentPath(path, context) : null;
        task.signal.throwIfAborted();
        const { state } = currentSessionTarget(target);
        const status = state.sessionStatusById[sessionId] ?? 'idle';
        if (authorizedPath !== null) {
          if (status === 'ready') return sessionSummary(state, config);
          if (status !== 'idle' && status !== 'error') throw new Error('The document is already changing state.');
          return loadDocument(target, authorizedPath, task);
        }
        if (status !== 'idle') {
          if (status === 'disconnecting') throw new Error('The document is already unloading.');
          task.setCancellable(false);
          await disconnectSession(sessionId);
        }
        return sessionSummary(currentSessionTarget(target).state, config);
      });
    }),

  applicationTool('document_forget_recent', 'data', 'Remove a document shortcut from Recent. The original file and any open session are preserved.',
    { path: pathProperty }, ['path'], args => {
      const path = stringArg(args, 'path');
      const state = useRecentDocumentsStore.getState();
      const removed = state.documents.some(entry => entry.path === path);
      if (removed) state.removeDocument(path);
      return { path, removed };
    }),

  applicationTool('document_save', 'data', 'Save an immutable session snapshot as a UGS archive in an approved directory.',
    { ...sessionProperties, path: pathProperty }, [...sessionRequired, 'path'], (args, context) => {
      const target = readSessionTarget(args);
      const requestedPath = stringArg(args, 'path');
      return context.startTask(`Save ${target.config.name} as UGS`, task => writeAuthorizedOutput(context, task, requestedPath, ['ugs'], async path => {
        task.update({ phase: 'saving', sessionId: target.sessionId });
        const result = await writeSessionArchive(target.sessionId, { path }, {
          signal: task.signal,
          beforeCapture: () => { currentSessionTarget(target); },
          beforeCommit: () => task.setCancellable(false),
        });
        return { ...result, sessionId: target.sessionId, generation: target.generation };
      }));
    }),

  applicationTool('document_recover', 'data', 'Open a listed crash recovery snapshot and consume it after successful recovery.',
    { recoverySessionId: identifier }, ['recoverySessionId'], (args, context) => {
      const id = stringArg(args, 'recoverySessionId');
      const recovery = useRecoveryStore.getState().entries.find(item => item.sessionId === id);
      if (!recovery) throw new Error('The recovery snapshot is no longer available.');
      return context.startTask('Recover session snapshot', async task => {
        if (!useRecoveryStore.getState().entries.includes(recovery)) throw new Error('The recovery snapshot has changed.');
        const result = await restoreSessionRecovery(id, {
          signal: task.signal,
          authorize: path => authorizeDocumentPath(path, context),
          beforeConsume: () => task.setCancellable(false),
        });
        selectOpenedDocument(context, result.sessionId);
        return { ...result, name: result.name.slice(0, 1024), generation: 0, recoveredFrom: id };
      });
    }),

  applicationTool('document_discard_recovery', 'data', 'Delete the selected crash recovery snapshot in a directory granted to this client.',
    { recoverySessionId: identifier }, ['recoverySessionId'], (args, context) => {
      const recoverySessionId = stringArg(args, 'recoverySessionId');
      return context.startTask('Discard recovery snapshot', async task => {
        await discardSessionRecovery(recoverySessionId, async entry => {
          await context.authorizePath(entry.path, 'write');
          task.setCancellable(false);
        });
        return { recoverySessionId, discarded: true };
      });
    }),
];
