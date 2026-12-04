import type { ParameterRecord } from './parameters';

export interface LogParameterValue extends ParameterRecord {
  parameterId: number;
  protocol: 'hammer';
  elementCount: number;
  valueSize: number;
}

export interface LogParameterSnapshot {
  sessionId: string;
  snapshotId: string;
  timestampUs: string;
  parameters: LogParameterValue[];
}

/** IPC chunks only represent snapshots already completed and checked by the file parser. */
export interface LogParameterSnapshotChunk extends LogParameterSnapshot {
  totalCount: number;
  offset: number;
}
