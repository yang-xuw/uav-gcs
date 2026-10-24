import type { ChannelSampleBuffer } from '../data/ChannelSampleBuffer';
import type { PlotChartConfig } from './plot';

export type TuningMetric = 'attitude' | 'rate' | 'position' | 'velocity';
export type TuningAxis = 0 | 1 | 2;
export type AttitudeFeedback = 'ATTITUDE' | 'ATTITUDE_QUATERNION';
export interface TuningTelemetry {
  startedAtMs: number | null;
  samples: Record<string, ChannelSampleBuffer>;
  angles: Record<string, { value: number; timestampMs: number }>;
  timing: Record<string, { timestampMs: number; intervalMs: number }>;
}
export interface TuningResponses {
  attitudeAxis: TuningAxis;
  positionAxis: TuningAxis;
  charts: Record<string, { generation: number; originMs: number; clearEpoch: number; config: PlotChartConfig }>;
}
export const RESPONSE_STALE_MS = 1000;
export const EMPTY_TUNING_TELEMETRY: TuningTelemetry = { startedAtMs: null, samples: {}, angles: {}, timing: {} };
export const DEFAULT_TUNING_RESPONSES: TuningResponses = { attitudeAxis: 0, positionAxis: 2, charts: {} };
