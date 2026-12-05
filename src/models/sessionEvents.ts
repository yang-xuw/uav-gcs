import type {
  ChannelDescriptor,
  ChannelSampleBatch,
  DecodedMessage,
  MavlinkAutopilotVersion,
  MavlinkParameterValue,
  MavlinkShellOutput,
  RawFrameEvent,
  RemoteLogCatalogSnapshot,
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  SessionLogEntry,
  SessionPeerSnapshotEvent,
  SessionRepeatSendEvent,
  SessionStatusEvent,
} from './session';
import type { ParameterActivity, ParameterBatchProgress, ParameterDefinitions } from './parameters';
import type { MessageIntervalStatus } from './mavlink/messageInterval';
import type { LogParameterSnapshotChunk } from './logParameters';

interface SessionEventPayloads {
  'session-log-parameter-snapshot': LogParameterSnapshotChunk;
  'session-status': SessionStatusEvent;
  'session-repeat-send': SessionRepeatSendEvent;
  'session-raw-frames': RawFrameEvent[];
  'session-decoded-messages': DecodedMessage[];
  'session-channel-descriptors': ChannelDescriptor[];
  'session-channel-samples': ChannelSampleBatch[];
  'session-logs': SessionLogEntry | SessionLogEntry[];
  'session-mavlink-params': MavlinkParameterValue[];
  'session-mavlink-param-activity': ParameterActivity[];
  'session-mavlink-param-batch': ParameterBatchProgress[];
  'session-mavlink-param-definitions': ParameterDefinitions[];
  'session-mavlink-shell-output': MavlinkShellOutput[];
  'session-mavlink-message-interval': MessageIntervalStatus[];
  'session-mavlink-autopilot-versions': MavlinkAutopilotVersion[];
  'session-peers': SessionPeerSnapshotEvent;
  'session-remote-log-catalog': RemoteLogCatalogSnapshot;
  'session-remote-log-download-progress': RemoteLogDownloadProgress[];
  'session-remote-log-delete-progress': RemoteLogDeleteProgress[];
}

export type SessionEvent = {
  [K in keyof SessionEventPayloads]: {
    sessionId: string;
    generation: number;
    deliveryId?: number;
    name: K;
    payload: SessionEventPayloads[K];
  }
}[keyof SessionEventPayloads];
