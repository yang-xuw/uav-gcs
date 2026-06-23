import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import {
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
  type DecodedMessageGroup,
  type PlotPanelUiState,
  useSessionStore,
} from '../store/useSessionStore';

const ARCHIVE_FORMAT = 'uav-gcs.session-archive';
const ARCHIVE_VERSION = 1;
const ARCHIVE_EXTENSION = '.ugcssession';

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

function ensureArchiveExtension(path: string): string {
  return path.toLowerCase().endsWith(ARCHIVE_EXTENSION)
    ? path
    : `${path}${ARCHIVE_EXTENSION}`;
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
    title: 'Save Session Archive',
    defaultPath: defaultArchivePath(config.name),
    filters: [
      {
        name: 'UAV GCS Session Archive',
        extensions: ['ugcssession'],
      },
    ],
  });

  if (!selected) return null;

  const archive = buildSessionArchive(sessionId);
  const archiveJson = JSON.stringify(archive);
  return saveSessionArchive(ensureArchiveExtension(selected), archiveJson);
}
