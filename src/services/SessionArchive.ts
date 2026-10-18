import { join as joinPath } from '@tauri-apps/api/path';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { ChannelSampleBuffer } from '../data/ChannelSampleBuffer';
import { normalizeBufferLimits, sessionBufferLimits } from '../models/bufferLimits';
import type { ChannelSample, SaveSessionArchiveResult, SessionConfig } from '../models/session';
import { isSessionArchivePath } from '../models/sessionSource';
import { enforceCacheBudget } from '../store/session/cacheBudget';
import { EMPTY_PLOT_PANEL_UI_STATE } from '../store/session/defaults';
import { pausePlotUiCharts } from '../store/session/plotState';
import type { DecodedMessageGroup } from '../store/session/types';
import { useSessionStore } from '../store/useSessionStore';
import {
  ARCHIVE_EXTENSION,
  ARCHIVE_FORMAT,
  ARCHIVE_VERSION,
  type SessionArchiveV1,
} from './archiveFormat';
import { readArchive } from './archiveReader';
import { archiveChunks } from './archiveStream';
import { refreshMemoryBudget } from './memoryBudget';
import { captureSessionAnalysis } from './sessionAnalysis';
import {
  abortSessionArchiveWrite,
  appendSessionArchiveWrite,
  beginSessionArchiveWrite,
  ensureSessionArchiveDirectory,
  finishSessionArchiveWrite,
  loadSessionArchive,
} from './SessionBridge';

let pendingArchiveTask: Promise<void> = Promise.resolve();

/** Only one archive can hold temporary parsed data or a save snapshot at a time. */
function scheduleArchiveTask<T>(run: () => Promise<T>): Promise<T> {
  const task = pendingArchiveTask.then(run);
  pendingArchiveTask = task.then(() => { }, () => { });
  return task;
}

function sanitizeFilenamePart(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_');
  return cleaned || 'session';
}

function defaultArchivePath(sessionName: string): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .replace('Z', '');
  return `${sanitizeFilenamePart(sessionName)}_${stamp}${ARCHIVE_EXTENSION}`;
}

async function defaultArchiveDocumentPath(sessionName: string): Promise<string> {
  const filename = defaultArchivePath(sessionName);
  try {
    const archiveDir = await ensureSessionArchiveDirectory();
    return await joinPath(archiveDir.path, filename);
  } catch {
    return filename;
  }
}

function ensureArchiveExtension(path: string): string {
  return isSessionArchivePath(path)
    ? path
    : `${path}${ARCHIVE_EXTENSION}`;
}

function basename(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

function withSessionId<T extends { sessionId: string; }>(item: T, sessionId: string): T {
  return { ...item, sessionId };
}

function rewriteDecodedGroups(
  groups: Record<string, DecodedMessageGroup> | undefined,
  sessionId: string,
): Record<string, DecodedMessageGroup> {
  const next: Record<string, DecodedMessageGroup> = {};
  for (const [key, group] of Object.entries(groups ?? {})) {
    next[key] = {
      ...group,
      lastMessage: {
        ...group.lastMessage,
        sessionId,
      },
    };
  }
  return next;
}

async function rewriteChannelSamples(
  sampleMap: Record<string, ChannelSample[]> | undefined,
  sessionId: string,
): Promise<Record<string, ChannelSampleBuffer>> {
  const next: Record<string, ChannelSampleBuffer> = {};
  let workStarted = performance.now();
  for (const [channelKey, samples] of Object.entries(sampleMap ?? {})) {
    let buffer = ChannelSampleBuffer.empty;
    for (let index = 0; index < samples.length; index += 4096) {
      const chunk = samples.slice(index, index + 4096);
      // Parsed archive objects have no external observers yet; reuse them.
      for (const sample of chunk) sample.sessionId = sessionId;
      buffer = buffer.append(chunk);
      if (performance.now() - workStarted >= 8) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        workStarted = performance.now();
      }
    }
    next[channelKey] = buffer;
  }
  return next;
}

function archiveSessionName(archive: SessionArchiveV1, path: string): string {
  const originalName = archive.session.config.name?.trim();
  if (originalName) return `${originalName} Archive`;
  return basename(path).replace(/\.ugs$/i, '') || 'Session Archive';
}

export type SessionArchiveSnapshot = Omit<SessionArchiveV1, 'data'> & {
  data: Omit<SessionArchiveV1['data'], 'channelSamples'> & {
    channelSamples: Record<string, ChannelSampleBuffer>;
  };
};

/** Captures immutable references before asynchronous serialization begins. */
export function captureSessionArchive(sessionId: string): SessionArchiveSnapshot {
  const state = useSessionStore.getState();
  const config = state.sessionsById[sessionId];
  if (!config) {
    throw new Error(`Session ${sessionId} does not exist`);
  }
  const plotUi = state.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE;
  const analysis = captureSessionAnalysis(sessionId);

  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    savedAtMs: Date.now(),
    app: {
      name: 'uav-gcs',
    },
    capture: {
      rawFramePayload: 'full-hex',
      note: 'Raw frames contain complete hexadecimal and lossy UTF-8 text representations.',
    },
    session: {
      config,
      status: state.sessionStatusById[sessionId] ?? 'idle',
      statusMessage: state.sessionStatusMessageById[sessionId] ?? null,
      startedAtMs: state.sessionStartedAtMsById[sessionId] ?? 0,
      selectedPeerId: state.selectedPeerBySession[sessionId] ?? null,
      peers: state.peersBySession[sessionId] ?? [],
    },
    limits: {
      rawFrames: sessionBufferLimits(state.sessionsById[sessionId]).rawFrames,
    },
    data: {
      rawFrames: state.rawFramesBySession[sessionId] ?? [],
      decodedGroups: state.decodedGroupsBySession[sessionId] ?? {},
      channelDescriptors: state.channelDescriptorsBySession[sessionId] ?? [],
      channelSamples: state.channelSamplesBySession[sessionId] ?? {},
      logs: state.logsBySession[sessionId] ?? [],
      plotUi: analysis ? { ...plotUi, analysis } : plotUi,
      remoteLogs: {
        catalog: state.remoteLogCatalogBySession[sessionId] ?? [],
        download: Object.values(state.remoteLogDownloadsBySession[sessionId] ?? {}).at(-1) ?? null,
        downloadsByPeer: state.remoteLogDownloadsBySession[sessionId] ?? {},
      },
    },
  };
}

export async function saveSessionArchiveForSession(
  sessionId: string,
): Promise<SaveSessionArchiveResult | null> {
  const config = useSessionStore.getState().sessionsById[sessionId];
  if (!config) {
    throw new Error(`Session ${sessionId} does not exist`);
  }

  const selected = await saveFileDialog({
    title: 'Save UGS',
    defaultPath: await defaultArchiveDocumentPath(config.name),
    filters: [
      {
        name: 'UAV GCS Session',
        extensions: ['ugs'],
      },
    ],
  });

  if (!selected) return null;

  return writeSessionArchive(sessionId, { path: ensureArchiveExtension(selected) });
}

export function writeSessionArchive(
  sessionId: string, target: { path: string; } | { recoverySessionId: string; },
): Promise<SaveSessionArchiveResult> {
  return scheduleArchiveTask(() => writeArchive(sessionId, target));
}

async function writeArchive(
  sessionId: string, target: { path: string; } | { recoverySessionId: string; },
): Promise<SaveSessionArchiveResult> {
  const snapshot = captureSessionArchive(sessionId);
  const writeId = await beginSessionArchiveWrite(target);
  try {
    for await (const chunk of archiveChunks(snapshot)) await appendSessionArchiveWrite(writeId, chunk);
    return await finishSessionArchiveWrite(writeId);
  } catch (error) {
    // Preserve the original error; the backend also drops failed transactions.
    await abortSessionArchiveWrite(writeId).catch(() => { });
    throw error;
  }
}

export interface OpenSessionArchiveResult {
  sessionId: string;
  path: string;
  name: string;
  rawFrameCount: number;
  logCount: number;
}

export function openSessionArchivePath(path: string): Promise<OpenSessionArchiveResult> {
  return scheduleArchiveTask(() => restoreArchive(path));
}

async function restoreArchive(path: string): Promise<OpenSessionArchiveResult> {
  await refreshMemoryBudget(true);
  const loaded = await loadSessionArchive(path);
  const archive = await readArchive(loaded.archiveJson);
  const sessionId = crypto.randomUUID();
  const config: SessionConfig = {
    ...archive.session.config,
    id: sessionId,
    limits: normalizeBufferLimits({ ...archive.session.config.limits, ...archive.limits }),
    name: archiveSessionName(archive, loaded.path),
    transport: {
      kind: 'file',
      path: loaded.path,
      readOnly: true,
    },
  };

  const rawFrames = (archive.data.rawFrames ?? []).map((frame) =>
    withSessionId(frame, sessionId),
  );
  const decodedGroups = rewriteDecodedGroups(archive.data.decodedGroups, sessionId);
  const channelDescriptors = (archive.data.channelDescriptors ?? []).map((descriptor) =>
    withSessionId(descriptor, sessionId),
  );
  const channelSamples = await rewriteChannelSamples(archive.data.channelSamples, sessionId);
  const logs = (archive.data.logs ?? []).map((entry) => withSessionId(entry, sessionId));
  const remoteCatalog = (archive.data.remoteLogs?.catalog ?? []).map((entry) =>
    withSessionId(entry, sessionId),
  );
  const remoteDownloads = Object.fromEntries(
    Object.entries(archive.data.remoteLogs?.downloadsByPeer ?? (archive.data.remoteLogs?.download
      ? { [archive.data.remoteLogs.download.peerId ?? 'local']: archive.data.remoteLogs.download }
      : {})).map(([peer, progress]) => [peer, withSessionId(progress, sessionId)]),
  );
  const plotUi = pausePlotUiCharts(archive.data.plotUi ?? EMPTY_PLOT_PANEL_UI_STATE);

  await refreshMemoryBudget();
  const state = useSessionStore.getState();
  const candidate = enforceCacheBudget(state, {
    ...state,
    sessionsById: {
      ...state.sessionsById,
      [sessionId]: config,
    },
    sessionOrder: state.sessionOrder.includes(sessionId)
      ? state.sessionOrder
      : [...state.sessionOrder, sessionId],
    activeSessionId: sessionId,
    sessionStatusById: {
      ...state.sessionStatusById,
      [sessionId]: 'ready',
    },
    sessionStartedAtMsById: {
      ...state.sessionStartedAtMsById,
      [sessionId]: archive.session.startedAtMs ?? 0,
    },
    sessionStatusMessageById: {
      ...state.sessionStatusMessageById,
      [sessionId]: 'archive',
    },
    rawFramesBySession: {
      ...state.rawFramesBySession,
      [sessionId]: rawFrames,
    },
    decodedGroupsBySession: {
      ...state.decodedGroupsBySession,
      [sessionId]: decodedGroups,
    },
    channelDescriptorsBySession: {
      ...state.channelDescriptorsBySession,
      [sessionId]: channelDescriptors,
    },
    channelSamplesBySession: {
      ...state.channelSamplesBySession,
      [sessionId]: channelSamples,
    },
    logsBySession: {
      ...state.logsBySession,
      [sessionId]: logs,
    },
    peersBySession: {
      ...state.peersBySession,
      [sessionId]: archive.session.peers ?? [],
    },
    selectedPeerBySession: {
      ...state.selectedPeerBySession,
      [sessionId]: archive.session.selectedPeerId ?? null,
    },
    plotUiBySession: {
      ...state.plotUiBySession,
      [sessionId]: plotUi,
    },
    remoteLogCatalogBySession: {
      ...state.remoteLogCatalogBySession,
      [sessionId]: remoteCatalog,
    },
    remoteLogDownloadsBySession: {
      ...state.remoteLogDownloadsBySession,
      [sessionId]: remoteDownloads,
    },
    workspaceErrorsBySession: {
      ...state.workspaceErrorsBySession,
    },
  });
  const budgetError = candidate.cacheErrorsBySession[sessionId];
  if (budgetError) throw new Error(budgetError);
  useSessionStore.setState(candidate, true);

  return {
    sessionId,
    path: loaded.path,
    name: config.name,
    rawFrameCount: rawFrames.length,
    logCount: logs.length,
  };
}
