import type { ParameterValue } from '../../parameters';

export type ProfileParameterType = 'bool' | 'int32' | 'uint32' | 'int64' | 'uint64' | 'float32' | 'bytes' | 'string';
export type ParameterExportScope = 'differences' | 'all';

export interface ProfileParameter {
  name: string;
  type: ProfileParameterType;
  elementCount: number;
  valueSize: number;
  // INT64/UINT64 use decimal strings; FLOAT32 negative zero uses "-0" across JSON/IPC.
  value: ParameterValue;
}

export interface ParameterProfile {
  format: 'uav-gcs-parameter-diff' | 'uav-gcs-parameters';
  version: 1;
  protocol: 'hammer';
  createdAt: string;
  metadataHash: string | null;
  parameters: ProfileParameter[];
}
