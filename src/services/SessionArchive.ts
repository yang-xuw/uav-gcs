import { RecordBuffer } from '../data/RecordBuffer';
import { RawFrameBuffer } from '../data/RawFrameBuffer';
import { join as joinPath } from '@tauri-apps/api/path';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { ChannelSampleBuffer } from '../data/ChannelSampleBuffer';
import { normalizeBufferLimits, sessionBufferLimits } from '../models/bufferLimits';
import type { ChannelSample, DecodedMessage, SaveSessionArchiveResult, SessionConfig } from '../models/session';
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
  abortDocumentWrite,
  appendDocumentWrite,
  beginSessionArchiveWrite,
  ensureSessionArchiveDirectory,
  finishDocumentWrite,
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
  signal?: AbortSignal,
): Promise<Record<string, ChannelSampleBuffer>> {
  const next: Record<string, ChannelSampleBuffer> = {};
  let workStarted = performance.now();
  for (const [channelKey, samples] of Object.entries(sampleMap ?? {})) {
    let buffer = ChannelSampleBuffer.empty;
    for (let index = 0; index < samples.length; index += 4096) {
      signal?.throwIfAborted();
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
  data: Omit<SessionArchiveV1['data'], 'channelSamples' | 'rawFrames' | 'messageHistory'> & {
    rawFrames: RawFrameBuffer;
    messageHistory?: RecordBuffer<DecodedMessage>;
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
      logParameterSnapshots: state.logParameterSnapshotsBySession[sessionId] ?? [],
      rawFrames: state.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty,
      messageHistory: state.messageHistoryBySession[sessionId],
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

/** Saves a session to `session/` under a timestamped name without asking where, e.g. to send it. */
export async function saveSessionSnapshot(sessionId: string): Promise<SaveSessionArchiveResult> {
  const config = useSessionStore.getState().sessionsById[sessionId];
  if (!config) {
    throw new Error(`Session ${sessionId} does not exist`);
  }
  const archiveDir = await ensureSessionArchiveDirectory();
  const path = await joinPath(archiveDir.path, defaultArchivePath(config.name));
  return writeSessionArchive(sessionId, { path });
}

interface ArchiveWriteOptions {
  signal?: AbortSignal;
  beforeCapture?: () => void;
  beforeCommit?: () => void;
}

export function writeSessionArchive(
  sessionId: string, target: { path: string; } | { recoverySessionId: string; }, options: ArchiveWriteOptions = {},
): Promise<SaveSessionArchiveResult> {
  return scheduleArchiveTask(() => writeArchive(sessionId, target, options));
}

async function writeArchive(
  sessionId: string, target: { path: string; } | { recoverySessionId: string; }, options: ArchiveWriteOptions,
): Promise<SaveSessionArchiveResult> {
  options.signal?.throwIfAborted();
  options.beforeCapture?.();
  const snapshot = captureSessionArchive(sessionId);
  const writeId = await beginSessionArchiveWrite(target);
  try {
    for await (const chunk of archiveChunks(snapshot)) {
      options.signal?.throwIfAborted();
      await appendDocumentWrite(writeId, chunk);
    }
    options.signal?.throwIfAborted();
    options.beforeCommit?.();
    return await finishDocumentWrite(writeId);
  } catch (error) {
    // Preserve the original error; the backend also drops failed transactions.
    await abortDocumentWrite(writeId).catch(() => { });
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

export function openSessionArchivePath(path: string, signal?: AbortSignal): Promise<OpenSessionArchiveResult> {
  return scheduleArchiveTask(() => restoreArchive(path, signal));
}

async function restoreRecordHistory<T extends { sessionId: string }>(records: T[], sessionId: string, signal?: AbortSignal): Promise<RecordBuffer<T>> {
  let history = RecordBuffer.empty<T>();
  let started = performance.now();
  for (let i = 0; i < records.length; i += 4096) {
    signal?.throwIfAborted();
    const batch = records.slice(i, i + 4096);
    for (const record of batch) record.sessionId = sessionId;
    history = history.append(batch);
    if (performance.now() - started >= 8) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      started = performance.now();
    }
  }
  return history;
}

async function restoreArchive(path: string, signal?: AbortSignal): Promise<OpenSessionArchiveResult> {
  signal?.throwIfAborted();
  await refreshMemoryBudget(true);
  signal?.throwIfAborted();
  const archive = await readArchive(await loadSessionArchive(path), signal);
  const sessionId = crypto.randomUUID();
  const config: SessionConfig = {
    ...archive.session.config,
    id: sessionId,
    limits: normalizeBufferLimits({ ...archive.session.config.limits, ...archive.limits }),
    name: archiveSessionName(archive, path),
    transport: {
      kind: 'file',
      path,
      readOnly: true,
    },
  };

  const rawFrames = await restoreRecordHistory(archive.data.rawFrames, sessionId, signal);
  const history = archive.data.messageHistory && await restoreRecordHistory(archive.data.messageHistory, sessionId, signal);
  const decodedGroups = rewriteDecodedGroups(archive.data.decodedGroups, sessionId);
  const channelDescriptors = (archive.data.channelDescriptors ?? []).map((descriptor) =>
    withSessionId(descriptor, sessionId),
  );
  const channelSamples = await rewriteChannelSamples(archive.data.channelSamples, sessionId, signal);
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
  signal?.throwIfAborted();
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
    messageHistoryBySession: history
      ? { ...state.messageHistoryBySession, [sessionId]: history } : state.messageHistoryBySession,
    decodedGroupsBySession: {
      ...state.decodedGroupsBySession,
      [sessionId]: decodedGroups,
    },
    logParameterSnapshotsBySession: {
      ...state.logParameterSnapshotsBySession,
      [sessionId]: (archive.data.logParameterSnapshots ?? []).map(snapshot => ({ ...snapshot, sessionId })),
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
    path,
    name: config.name,
    rawFrameCount: rawFrames.length,
    logCount: logs.length,
  };
}
