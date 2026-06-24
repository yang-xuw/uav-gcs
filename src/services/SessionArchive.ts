import { open as openFileDialog, save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { join as joinPath } from '@tauri-apps/api/path';
import {
  ensureSessionArchiveDirectory,
  loadSessionArchive,
  saveSessionArchive,
  type ChannelDescriptor,
  type ChannelSample,
  type RawFrameEvent,
  type RemoteLogDownloadProgress,
  type RemoteLogEntry,
  type SaveSessionArchiveResult,
  type SessionConfig,
  type SessionLogEntry,
  type SessionPeerInfo,
  type SessionStatus,
} from './SessionBridge';
import {
  DEFAULT_MAX_RAW_FRAMES,
  DEFAULT_MAX_SAMPLES_PER_CHANNEL,
  EMPTY_PLOT_PANEL_UI_STATE,
  pausePlotUiCharts,
  type DecodedMessageGroup,
  type PlotPanelUiState,
  useSessionStore,
} from '../store/useSessionStore';

const ARCHIVE_FORMAT = 'uav-gcs.session-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_EXTENSION = '.ugs';

export interface SessionArchiveV1 {
  format: typeof ARCHIVE_FORMAT;
  version: typeof ARCHIVE_VERSION;
  savedAtMs: number;
  app: {
    name: 'uav-gcs';
  };
  capture: {
    rawFramePayload: 'preview-only';
    note: string;
  };
  session: {
    config: SessionConfig;
    status: SessionStatus;
    statusMessage: string | null;
    startedAtMs: number;
    selectedPeerId: string | null;
    peers: SessionPeerInfo[];
  };
  limits: {
    rawFrames: number;
    numericSamplesPerChannel: number;
  };
  data: {
    rawFrames: RawFrameEvent[];
    decodedGroups: Record<string, DecodedMessageGroup>;
    channelDescriptors: ChannelDescriptor[];
    channelSamples: Record<string, ChannelSample[]>;
    logs: SessionLogEntry[];
    plotUi: PlotPanelUiState;
    remoteLogs: {
      catalog: RemoteLogEntry[];
      download: RemoteLogDownloadProgress | null;
    };
  };
}

function sanitizeFilenamePart(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseSessionArchive(archiveJson: string): SessionArchiveV1 {
  const value: unknown = JSON.parse(archiveJson);
  if (!isObject(value)) {
    throw new Error('Archive root is not an object');
  }
  if (value.format !== ARCHIVE_FORMAT) {
    throw new Error('Unsupported archive format');
  }
  if (value.version !== ARCHIVE_VERSION) {
    throw new Error(`Unsupported archive version: ${String(value.version)}`);
  }
  if (!isObject(value.session) || !isObject(value.data)) {
    throw new Error('Archive is missing session data');
  }
  const session = value.session;
  if (!isObject(session.config)) {
    throw new Error('Archive is missing session config');
  }
  return value as unknown as SessionArchiveV1;
}

function withSessionId<T extends { sessionId: string }>(item: T, sessionId: string): T {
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

function rewriteChannelSamples(
  sampleMap: Record<string, ChannelSample[]> | undefined,
  sessionId: string,
): Record<string, ChannelSample[]> {
  const next: Record<string, ChannelSample[]> = {};
  for (const [channelKey, samples] of Object.entries(sampleMap ?? {})) {
    next[channelKey] = samples.map((sample) => withSessionId(sample, sessionId));
  }
  return next;
}

function archiveSessionName(archive: SessionArchiveV1, path: string): string {
  const originalName = archive.session.config.name?.trim();
  if (originalName) return `${originalName} Archive`;
  return basename(path).replace(/\.ugs$/i, '') || 'Session Archive';
}

export function isSessionArchivePath(path: string): boolean {
  return path.toLowerCase().endsWith(ARCHIVE_EXTENSION);
}

export function isSessionArchiveConfig(config: SessionConfig): boolean {
  return config.transport.kind === 'file' && isSessionArchivePath(config.transport.path);
}

export function buildSessionArchive(sessionId: string): SessionArchiveV1 {
  const state = useSessionStore.getState();
  const config = state.sessionsById[sessionId];
  if (!config) {
    throw new Error(`Session ${sessionId} does not exist`);
  }

  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    savedAtMs: Date.now(),
    app: {
      name: 'uav-gcs',
    },
    capture: {
      rawFramePayload: 'preview-only',
      note: 'Raw frames currently contain frontend preview fields only; full raw-byte replay requires backend byte archiving.',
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
      rawFrames: state.rawFrameLimitBySession[sessionId] ?? DEFAULT_MAX_RAW_FRAMES,
      numericSamplesPerChannel:
        state.channelSampleLimitBySession[sessionId] ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL,
    },
    data: {
      rawFrames: state.rawFramesBySession[sessionId] ?? [],
      decodedGroups: state.decodedGroupsBySession[sessionId] ?? {},
      channelDescriptors: state.channelDescriptorsBySession[sessionId] ?? [],
      channelSamples: state.channelSamplesBySession[sessionId] ?? {},
      logs: state.logsBySession[sessionId] ?? [],
      plotUi: state.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE,
      remoteLogs: {
        catalog: state.remoteLogCatalogBySession[sessionId] ?? [],
        download: state.remoteLogDownloadBySession[sessionId] ?? null,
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

  const archive = buildSessionArchive(sessionId);
  const archiveJson = JSON.stringify(archive);
  return saveSessionArchive(ensureArchiveExtension(selected), archiveJson);
}

export interface OpenSessionArchiveResult {
  sessionId: string;
  path: string;
  name: string;
  rawFrameCount: number;
  logCount: number;
}

export async function openSessionArchivePath(path: string): Promise<OpenSessionArchiveResult> {
  const loaded = await loadSessionArchive(path);
  const archive = parseSessionArchive(loaded.archiveJson);
  const sessionId = crypto.randomUUID();
  const config: SessionConfig = {
    ...archive.session.config,
    id: sessionId,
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
  const channelSamples = rewriteChannelSamples(archive.data.channelSamples, sessionId);
  const logs = (archive.data.logs ?? []).map((entry) => withSessionId(entry, sessionId));
  const remoteCatalog = (archive.data.remoteLogs?.catalog ?? []).map((entry) =>
    withSessionId(entry, sessionId),
  );
  const remoteDownload = archive.data.remoteLogs?.download
    ? withSessionId(archive.data.remoteLogs.download, sessionId)
    : null;
  const plotUi = pausePlotUiCharts(archive.data.plotUi ?? EMPTY_PLOT_PANEL_UI_STATE);

  useSessionStore.setState((state) => ({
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
    rawFrameLimitBySession: {
      ...state.rawFrameLimitBySession,
      [sessionId]: archive.limits?.rawFrames ?? Math.max(rawFrames.length, DEFAULT_MAX_RAW_FRAMES),
    },
    channelSampleLimitBySession: {
      ...state.channelSampleLimitBySession,
      [sessionId]:
        archive.limits?.numericSamplesPerChannel ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL,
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
    remoteLogDownloadBySession: {
      ...state.remoteLogDownloadBySession,
      [sessionId]: remoteDownload,
    },
    workspaceError: null,
  }));

  return {
    sessionId,
    path: loaded.path,
    name: config.name,
    rawFrameCount: rawFrames.length,
    logCount: logs.length,
  };
}

export async function openSessionArchiveFromFile(): Promise<OpenSessionArchiveResult | null> {
  const selected = await openFileDialog({
    title: 'Open UGS',
    filters: [
      {
        name: 'UAV GCS Session',
        extensions: ['ugs'],
      },
    ],
    multiple: false,
  });

  if (!selected) return null;
  return openSessionArchivePath(selected as string);
}
