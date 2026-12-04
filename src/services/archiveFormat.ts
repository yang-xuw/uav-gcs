import type { PlotPanelUiState } from '../models/plot';
import type {
  ChannelDescriptor,
  ChannelSample,
  DecodedMessage,
  RawFrameEvent,
  RemoteLogDownloadProgress,
  RemoteLogEntry,
  SessionConfig,
  SessionLogEntry,
  SessionPeerInfo,
  SessionStatus,
} from '../models/session';
import type { DecodedMessageGroup } from '../store/session/types';
import type { LogParameterSnapshot } from '../models/logParameters';

export const ARCHIVE_FORMAT = 'uav-gcs.session-archive';
export const ARCHIVE_VERSION = 1;
export const ARCHIVE_EXTENSION = '.ugs';

export interface SessionArchiveV1 {
  format: typeof ARCHIVE_FORMAT;
  version: typeof ARCHIVE_VERSION;
  savedAtMs: number;
  app: {
    name: 'uav-gcs';
  };
  capture: {
    rawFramePayload: 'full-hex';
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
    rawFrames: number | null;
  };
  data: {
    logParameterSnapshots?: LogParameterSnapshot[];
    rawFrames: RawFrameEvent[];
    messageHistory?: DecodedMessage[];
    decodedGroups: Record<string, DecodedMessageGroup>;
    channelDescriptors: ChannelDescriptor[];
    channelSamples: Record<string, ChannelSample[]>;
    logs: SessionLogEntry[];
    plotUi: PlotPanelUiState;
    remoteLogs: {
      catalog: RemoteLogEntry[];
      download: RemoteLogDownloadProgress | null;
      downloadsByPeer?: Record<string, RemoteLogDownloadProgress>;
    };
  };
}
