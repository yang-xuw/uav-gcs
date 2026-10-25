import { RADIO_FIELDS, radioField, type RadioKey, type RadioSnapshot, type RadioIssue } from '../../../../models/mavlink/hammer/radio';
import type { ParameterValue } from '../../../../models/parameters';
import type { ParameterValues } from '../../../../models/mavlink/hammer/parameterConfiguration';
import type { MavlinkParameterValue } from '../../../../models/session';
import { configurationBound, numericConfigurationIssues, numericConfigurationSnapshot } from '../parameters/numericConfiguration';

export function radioSnapshot(params: MavlinkParameterValue[], metadataHash?: string | null): RadioSnapshot {
  return numericConfigurationSnapshot(RADIO_FIELDS, params, metadataHash);
}

export function radioEnumOptions(param: MavlinkParameterValue | undefined, indices: number[] = [0]) {
  return (param?.metadata?.values ?? []).filter((option): option is { value: number; label: string } => {
    const value = option.value;
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
      && indices.every(index => value >= (configurationBound(param, 'min', index) ?? 0) && value <= (configurationBound(param, 'max', index) ?? 0xffffffff));
  });
}
export function channelOptions(snapshot: RadioSnapshot, key: RadioKey): number[] {
  const { param, error } = snapshot.bindings[key]; if (!param || error) return [];
  const minimum = Math.max(radioField(key).optional ? 0 : 1, configurationBound(param, 'min') ?? 0);
  const maximum = Math.min(16, configurationBound(param, 'max') ?? 16);
  return Array.from({ length: 17 }, (_, i) => i).filter(value => value >= minimum && value <= maximum);
}
export const THREE_POSITION_BINS = [[0, 1, 2], [3, 4], [5]];
export const supportsThreePositions = (value: ParameterValue | undefined) => Array.isArray(value) && value.length === 6
  && THREE_POSITION_BINS.every(indices => indices.every(index => value[index] === value[indices[0]]));
export function setModeBins(value: ParameterValue | undefined, indices: number[], mode: number): ParameterValue | undefined {
  return Array.isArray(value) && value.length === 6 ? value.map((old, index) => indices.includes(index) ? mode : old) : undefined;
}
export const normalizeRadioChannel = (microseconds: number): number => Math.max(-1, Math.min(1, (microseconds - 1500) / 512));
export const nominalModeBin = (value: number): number => Math.max(0, Math.min(5, Math.floor(3 * (value + 1))));

export function validateRadio(snapshot: RadioSnapshot, edits: ParameterValues): RadioIssue[] {
  return numericConfigurationIssues(RADIO_FIELDS, snapshot, edits, (key, value) => {
    if (radioField(key).channel && !channelOptions(snapshot, key).includes(Number(value))) throw new Error('Choose an available receiver channel.');
  });
}
