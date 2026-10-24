import { RADIO_KEYS, radioField, type RadioKey, type RadioSnapshot, type RadioIssue, type RadioField } from '../../models/radio';
import type { ParameterValue } from '../../models/parameters';
import type { ParameterValues } from '../../models/parameterConfiguration';
import type { MavlinkParameterValue } from '../../models/session';
import { parameterDraft, parseParameterDraft } from '../parameters/valueDraft';

function bindingError(field: RadioField, matches: MavlinkParameterValue[]): string | undefined {
  const param = matches[0];
  if (!param) return 'Not supported by this firmware';
  if (matches.length !== 1) return 'Ambiguous parameter definition';
  if (param.parameterId === undefined || param.paramType !== `HAMMER_PARAM_TYPE_${field.type}`
    || param.elementCount !== field.count || param.valueSize !== field.count * 4) return 'Incompatible parameter definition';
  if (param.readError) return `Read failed: ${param.readError}`;
  const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
  if (field.count === 1) return numeric(param.value) ? undefined : 'Current value unavailable';
  if (!Array.isArray(param.value) || param.value.length !== field.count || !param.value.every(numeric)) return 'Current array unavailable';
}

export function radioSnapshot(params: MavlinkParameterValue[], metadataHash?: string | null): RadioSnapshot {
  const bindings = {} as RadioSnapshot['bindings'], fields: RadioSnapshot['fields'] = {}, values: ParameterValues = {};
  for (const key of RADIO_KEYS) {
    const field = radioField(key), found = params.filter(param => param.protocol === 'hammer' && param.name === field.name);
    const param = found[0], error = bindingError(field, found);
    bindings[key] = { param, error };
    if (!error && param?.parameterId !== undefined) {
      values[param.parameterId] = param.value;
      fields[param.parameterId] = { name: param.name, restart: key === 'port' || Boolean(param.metadata?.rebootRequired), float32: field.type === 6 };
    }
  }
  const signature = JSON.stringify([metadataHash, RADIO_KEYS.map(key => {
    const { param, error } = bindings[key];
    return [key, error, param?.parameterId, param?.paramType, param?.elementCount, param?.valueSize, param?.metadata];
  })]);
  return { bindings, fields, values, signature };
}

export function radioValue(snapshot: RadioSnapshot, values: ParameterValues, key: RadioKey): ParameterValue | undefined {
  const { param, error } = snapshot.bindings[key];
  return !error && param?.parameterId !== undefined ? values[param.parameterId] : undefined;
}
export function radioBound(param: MavlinkParameterValue | undefined, kind: 'min' | 'max', index = 0): number | undefined {
  const raw = param?.metadata?.[kind], bound = Array.isArray(raw) ? raw[index] : raw;
  return typeof bound === 'number' && Number.isFinite(bound) ? bound : undefined;
}
export function radioEnumOptions(param: MavlinkParameterValue | undefined, indices: number[] = [0]) {
  return (param?.metadata?.values ?? []).filter((option): option is { value: number; label: string } => {
    const value = option.value;
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
      && indices.every(index => value >= (radioBound(param, 'min', index) ?? 0) && value <= (radioBound(param, 'max', index) ?? 0xffffffff));
  });
}
export function channelOptions(snapshot: RadioSnapshot, key: RadioKey): number[] {
  const { param, error } = snapshot.bindings[key]; if (!param || error) return [];
  const minimum = Math.max(radioField(key).optional ? 0 : 1, radioBound(param, 'min') ?? 0);
  const maximum = Math.min(16, radioBound(param, 'max') ?? 16);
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
  const issues: RadioIssue[] = [];
  for (const [id, value] of Object.entries(edits)) {
    const key = RADIO_KEYS.find(key => snapshot.bindings[key].param?.parameterId === Number(id));
    if (!key) { issues.push({ key: 'port', message: 'Parameter definitions changed. Discard edits and read the configuration again.' }); continue; }
    const { param, error } = snapshot.bindings[key];
    try {
      if (!param || error) throw new Error(error ?? 'Definition unavailable');
      if (param.metadata?.readOnly) throw new Error('Read-only parameter');
      parseParameterDraft(param, param.metadata ?? {}, parameterDraft(value));
      if (radioField(key).channel && !channelOptions(snapshot, key).includes(Number(value))) throw new Error('Choose an available receiver channel.');
    } catch (error) { issues.push({ key, message: `${radioField(key).label}: ${error instanceof Error ? error.message : String(error)}` }); }
  }
  return issues;
}
