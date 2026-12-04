import { RecordBuffer } from '../../data/RecordBuffer';
import type { ChannelSampleBuffer } from '../../data/ChannelSampleBuffer';
import type { PlotPanelUiState } from '../../models/plot';
import type {
  ChannelDescriptor,
  DecodedMessage,
  MavlinkAutopilotVersion,
  MavlinkParameterValue,
  RemoteLogEntry,
  SessionLogEntry,
  SessionPeerInfo,
} from '../../models/session';
import { type MavlinkProtocolStats } from './mavlinkStats';
import type { DecodedMessageGroup, PendingMavlinkParameterWrite } from './types';

export const RATE_WINDOW_MS = 5000;

export const RATE_DECAY_REFRESH_MS = 250;

export const MAX_RATE_TIMESTAMPS_PER_GROUP = 5000;

export const MAVLINK_SEQUENCE_MODULO = 256;

export const MAVLINK_FORWARD_GAP_LIMIT = 128;

export const EMPTY_MESSAGE_HISTORY = RecordBuffer.empty<DecodedMessage>();

export const EMPTY_DECODED_GROUPS: Record<string, DecodedMessageGroup> = {};

export const EMPTY_MAVLINK_PARAMS: Record<string, MavlinkParameterValue> = {};

export const EMPTY_MAVLINK_AUTOPILOT_VERSIONS: Record<
  string,
  MavlinkAutopilotVersion
> = {};

export const EMPTY_MAVLINK_PROTOCOL_STATS: MavlinkProtocolStats = {
  sources: {},
  totalPackets: 0,
  totalMissingPackets: 0,
  totalSequenceGaps: 0,
  totalSequenceResets: 0,
};

export const EMPTY_CHANNEL_DESCRIPTORS: ChannelDescriptor[] = [];

export const EMPTY_CHANNEL_SAMPLES: Record<string, ChannelSampleBuffer> = {};

export const EMPTY_LOGS: SessionLogEntry[] = [];

export const EMPTY_REMOTE_LOG_CATALOG: RemoteLogEntry[] = [];

export const EMPTY_SESSION_PEERS: SessionPeerInfo[] = [];

export const EMPTY_PLOT_PANEL_UI_STATE: PlotPanelUiState = {
  charts: [],
  clearEpoch: 0,
  layoutMode: 'list',
  columnSplitPercent: 50,
  flightOverviewApplied: false,
};

export const EMPTY_PENDING_MAVLINK_PARAM_WRITES: Record<
  string,
  PendingMavlinkParameterWrite
> = {};
