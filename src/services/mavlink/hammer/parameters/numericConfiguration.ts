import type { ConfigurationIssue, NumericConfigurationField, NumericConfigurationSnapshot, ParameterValues } from '../../../../models/mavlink/hammer/parameterConfiguration';
import type { ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { parameterDraft, parseParameterDraft } from '../../parameters/valueDraft';

function bindingError(field: NumericConfigurationField, matches: MavlinkParameterValue[]): string | undefined {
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

export function numericConfigurationSnapshot<K extends string>(schema: Record<K, NumericConfigurationField>, params: MavlinkParameterValue[], metadataHash?: string | null): NumericConfigurationSnapshot<K> {
  const bindings = {} as NumericConfigurationSnapshot<K>['bindings'], fields: NumericConfigurationSnapshot['fields'] = {}, values: ParameterValues = {};
  const keys = Object.keys(schema) as K[];
  for (const key of keys) {
    const field = schema[key], found = params.filter(param => param.protocol === 'hammer' && param.name === field.name);
    const param = found[0], error = bindingError(field, found);
    bindings[key] = { param, error };
    if (!error && param?.parameterId !== undefined) {
      values[param.parameterId] = param.value;
      fields[param.parameterId] = { name: param.name, restart: field.restart || Boolean(param.metadata?.rebootRequired), float32: field.type === 6 };
    }
  }
  const signature = JSON.stringify([metadataHash, keys.map(key => {
    const { param, error } = bindings[key];
    return [key, error, param?.parameterId, param?.paramType, param?.elementCount, param?.valueSize, param?.metadata];
  })]);
  return { bindings, fields, values, signature };
}
export function configurationValue<K extends string>(snapshot: NumericConfigurationSnapshot<K>, values: ParameterValues, key: K): ParameterValue | undefined {
  const { param, error } = snapshot.bindings[key];
  return !error && param?.parameterId !== undefined ? values[param.parameterId] : undefined;
}
export function configurationBound(param: MavlinkParameterValue | undefined, kind: 'min' | 'max', index = 0): number | undefined {
  const raw = param?.metadata?.[kind], bound = Array.isArray(raw) ? raw[index] : raw;
  return typeof bound === 'number' && Number.isFinite(bound) ? bound : undefined;
}
export function numericConfigurationIssues<K extends string>(schema: Record<K, NumericConfigurationField>, snapshot: NumericConfigurationSnapshot<K>, edits: ParameterValues,
  validate?: (key: K, value: ParameterValue) => void): ConfigurationIssue<K>[] {
  const issues: ConfigurationIssue<K>[] = [], keys = Object.keys(schema) as K[];
  for (const [id, value] of Object.entries(edits)) {
    const key = keys.find(key => snapshot.bindings[key].param?.parameterId === Number(id));
    if (!key) { issues.push({ message: 'Parameter definitions changed. Discard edits and read the configuration again.' }); continue; }
    const { param, error } = snapshot.bindings[key];
    try {
      if (!param || error) throw new Error(error ?? 'Definition unavailable');
      if (param.metadata?.readOnly) throw new Error('Read-only parameter');
      parseParameterDraft(param, param.metadata ?? {}, parameterDraft(value));
      validate?.(key, value);
    } catch (error) { issues.push({ key, message: `${schema[key].label}: ${error instanceof Error ? error.message : String(error)}` }); }
  }
  return issues;
}
