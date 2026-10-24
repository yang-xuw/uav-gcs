import type { ParameterConfigurationDraft, ConfigurationField } from './parameterConfiguration';
import type { MavlinkParameterValue } from './session';
import type { ParameterValues } from './parameterConfiguration';
import type { ParameterBatchProgress } from './parameters';

export const RADIO_FIELDS = {
  roll: { name: 'rc.roll', label: 'Roll', type: 3, count: 1, channel: true },
  pitch: { name: 'rc.pitch', label: 'Pitch', type: 3, count: 1, channel: true },
  throttle: { name: 'rc.throttle', label: 'Throttle', type: 3, count: 1, channel: true },
  yaw: { name: 'rc.yaw', label: 'Yaw', type: 3, count: 1, channel: true },
  mode: { name: 'rc.mode', label: 'Flight mode', type: 3, count: 1, channel: true },
  arm: { name: 'rc.arm', label: 'Arm / Disarm', type: 3, count: 1, channel: true },
  actuation: { name: 'rc.actuation', label: 'Full actuation', type: 3, count: 1, channel: true, optional: true },
  kill: { name: 'rc.kill', label: 'Emergency stop', type: 3, count: 1, channel: true, optional: true },
  tiltRoll: { name: 'rc.tilt.roll', label: 'Roll increment', type: 3, count: 1, channel: true, optional: true },
  tiltPitch: { name: 'rc.tilt.pitch', label: 'Pitch increment', type: 3, count: 1, channel: true, optional: true },
  reuse: { name: 'rc.tilt.reuse', label: 'Reuse Roll / Pitch sticks', type: 3, count: 1, channel: true, optional: true },
  modeMap: { name: 'rc.mode_map', label: 'Flight modes', type: 3, count: 6 },
  deadband: { name: 'rc.deadband', label: 'Centered input deadband', type: 6, count: 1 },
  port: { name: 'rc.port', label: 'Receiver port', type: 3, count: 1 },
  timeout: { name: 'rc.timeout_ms', label: 'Signal timeout', type: 3, count: 1 },
  tiltRate: { name: 'control.attitude.tilt_rate', label: 'Target angle rate', type: 6, count: 2 },
} as const;
export type RadioKey = keyof typeof RADIO_FIELDS;
export interface RadioField { name: string; label: string; type: 3 | 6; count: number; channel?: boolean; optional?: boolean }
export const radioField = (key: RadioKey): RadioField => RADIO_FIELDS[key];
export const RADIO_KEYS = Object.keys(RADIO_FIELDS) as RadioKey[];
export interface RadioBinding { param?: MavlinkParameterValue; error?: string }
export interface RadioSnapshot {
  bindings: Record<RadioKey, RadioBinding>; fields: Record<number, ConfigurationField>;
  values: ParameterValues; signature: string;
}
export interface RadioDraft extends ParameterConfigurationDraft {
  fields: Record<number, ConfigurationField>;
  view: 'mapping' | 'modes' | 'tilt'; modeEditor: 'three' | 'six';
  lastBatch?: ParameterBatchProgress;
}
export interface RadioConfigurationState { targets: Record<string, RadioDraft> }
export interface RadioIssue { key: RadioKey; message: string }
export const RADIO_CHANNEL_COUNT = 16;
export const RADIO_TELEMETRY_STALE_MS = 1000;
