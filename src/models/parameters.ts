import type { ActuatorCapabilities } from './mavlink/hammer/actuators';

export type ParameterScalar = number | string | boolean;
export type ParameterValue = ParameterScalar | ParameterScalar[] | null;
export type ParameterProtocol = 'standard' | 'hammer';
/** Value and presentation data shared by device parameters and log snapshots. */
export interface ParameterRecord {
  name: string;
  value: ParameterValue;
  paramType: string;
  protocol?: ParameterProtocol;
  parameterId?: number;
  elementCount?: number;
  valueSize?: number;
  metadata?: ParameterMetadata;
  readError?: string;
}
export interface ParameterMetadata {
  group?: string;
  summary?: string;
  description?: string;
  unit?: string;
  defaultValue?: ParameterValue;
  min?: ParameterValue;
  max?: ParameterValue;
  normLimits?: [number | null, number | null];
  rebootRequired?: boolean;
  readOnly?: boolean;
  values?: Array<{ value: number | string; label: string }>;
  enumError?: string;
}
export interface ParameterDefinitions {
  sessionId: string; peerId?: string; peerAddr?: string; systemId: number; componentId: number;
  metadataHash: string | null;
  actuatorCapabilities: { state: 'ready' | 'missing' | 'unsupported' | 'invalid'; value: ActuatorCapabilities | null; message: string | null };
  timestampMs: number;
}
export interface ParameterActivity {
  sessionId: string; peerId?: string; peerAddr?: string;
  systemId: number; componentId: number;
  protocol: ParameterProtocol;
  state: 'loading' | 'ready' | 'error' | 'writing' | 'saved' | 'storage-error' | 'unconfirmed';
  received: number; total: number;
  message?: string | null; requestId?: string | null; parameterId?: number | null;
  timestampMs: number;
  transfer?: { phase: 'metadata' | 'values'; receivedBytes: number; totalBytes: number };
}

export interface ParameterBatchItem {
  parameterId: number; name: string; value: ParameterValue;
  state: 'pending' | 'writing' | 'saved' | 'verified' | 'storage-error' | 'unconfirmed' | 'error' | 'conflict';
  message?: string | null;
}
export interface ParameterBatchProgress {
  sessionId: string; peerId?: string; peerAddr?: string; systemId: number; componentId: number;
  batchId: string; state: 'checking' | 'writing' | 'verifying' | 'complete' | 'failed' | 'cancelled';
  items: ParameterBatchItem[]; message?: string | null; timestampMs: number;
}
export const parameterBatchActive = (batch: ParameterBatchProgress | undefined) => Boolean(batch && ['checking', 'writing', 'verifying'].includes(batch.state));
export const parameterSourceKey = (source: { peerId?: string; systemId: number; componentId: number }) => `${source.peerId ?? 'local'}:${source.systemId}/${source.componentId}`;
