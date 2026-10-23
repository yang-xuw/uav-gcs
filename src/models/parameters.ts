export type ParameterScalar = number | string | boolean;
export type ParameterValue = ParameterScalar | ParameterScalar[] | null;
export type ParameterProtocol = 'standard' | 'hammer';
export interface ParameterMetadata {
  group?: string;
  summary?: string;
  description?: string;
  unit?: string;
  defaultValue?: ParameterValue;
  min?: ParameterValue;
  max?: ParameterValue;
  normLimits?: [number, number];
  rebootRequired?: boolean;
  readOnly?: boolean;
  values?: Array<{ value: number; label: string }>;
}
export interface ParameterActivity {
  sessionId: string; peerId?: string; peerAddr?: string;
  systemId: number; componentId: number;
  protocol: ParameterProtocol;
  state: 'loading' | 'ready' | 'error' | 'writing' | 'saved' | 'storage-error' | 'unconfirmed';
  received: number; total: number;
  message?: string | null; requestId?: string | null; parameterId?: number | null;
  timestampMs: number;
}
