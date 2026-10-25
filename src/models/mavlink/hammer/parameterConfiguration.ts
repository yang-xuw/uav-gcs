import type { ParameterBatchProgress, ParameterValue } from '../../parameters';
import type { MavlinkParameterValue } from '../../session';

export type ParameterValues = Record<number, ParameterValue>;
export interface ConfigurationField { name: string; restart: boolean; float32: boolean }
export interface ParameterConfigurationDraft {
  base: ParameterValues; edits: ParameterValues; signature: string; generation: number; needsRestart: boolean;
}
export interface NumericConfigurationField { name: string; label: string; type: 3 | 6; count: number; restart?: boolean }
export interface ConfigurationBinding { param?: MavlinkParameterValue; error?: string }
export interface NumericConfigurationSnapshot<K extends string = string> {
  bindings: Record<K, ConfigurationBinding>; fields: Record<number, ConfigurationField>;
  values: ParameterValues; signature: string;
}
export interface NamedConfigurationDraft extends ParameterConfigurationDraft {
  fields: Record<number, ConfigurationField>; lastBatch?: ParameterBatchProgress;
}
export interface ConfigurationIssue<K extends string = string> { key?: K; message: string }
export type ParameterValueEquals = (id: number, a: ParameterValue | undefined, b: ParameterValue | undefined) => boolean;
export function sameConfigurationValue(a: ParameterValue | undefined, b: ParameterValue | undefined, float32 = false): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameConfigurationValue(value, b[index], float32));
  if (float32 && typeof a === 'number' && typeof b === 'number') return Math.fround(a) === Math.fround(b);
  return a === b;
}
