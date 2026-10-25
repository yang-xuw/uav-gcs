import type { ParameterExportScope, ParameterProfile, ProfileParameter, ProfileParameterType } from '../../../../models/mavlink/hammer/parameterProfile';
import type { ParameterScalar, ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { hammerParameterWireValue, parameterDraft, parameterType, parseParameterDraft } from '../../parameters/valueDraft';

const TYPES: ProfileParameterType[] = ['bool', 'int32', 'uint32', 'int64', 'uint64', 'float32', 'bytes', 'string'];
const WIDTHS = [1, 4, 4, 8, 8, 4, 1, 1];
const MAX_PARAMETERS = 65535;
export const MAX_PROFILE_BATCH = 512;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateEntry(input: unknown): ProfileParameter {
  if (!object(input) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 4096
    || /[\0\r\n]/.test(input.name)) throw new Error('Invalid parameter name in file.');
  const type = TYPES.find(type => type === input.type);
  const { elementCount, valueSize, value } = input;
  if (!type || typeof elementCount !== 'number' || !Number.isInteger(elementCount) || elementCount < 1
    || typeof valueSize !== 'number' || valueSize < 1 || valueSize > 256
    || elementCount * WIDTHS[TYPES.indexOf(type)] !== valueSize) {
    throw new Error(`${input.name}: invalid parameter type or shape.`);
  }
  const array = type !== 'string' && (elementCount > 1 || type === 'bytes');
  if (Array.isArray(value) !== array || Array.isArray(value) && value.length !== elementCount) {
    throw new Error(`${input.name}: incorrect array length or value shape.`);
  }
  const values: unknown[] = Array.isArray(value) ? value : [value];
  const valid = (item: unknown): item is ParameterScalar => {
    if (type === 'bool') return typeof item === 'boolean';
    if (type === 'string') return typeof item === 'string';
    if (type === 'int64' || type === 'uint64') return typeof item === 'string' && /^-?\d+$/.test(item);
    if (type === 'float32' && item === '-0') return true;
    return typeof item === 'number' && Number.isFinite(item);
  };
  if (!values.every(valid)) throw new Error(`${input.name}: value does not match ${type}.`);
  const entry: ProfileParameter = { name: input.name, type, elementCount, valueSize, value: array ? values : values[0] };
  const param = profileParameter(entry);
  try {
    const parsed = parseParameterDraft(param, {}, parameterDraft(entry.value));
    entry.value = hammerParameterWireValue(parsed);
  } catch (error) {
    throw new Error(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  return entry;
}

function profileParameter(entry: ProfileParameter): MavlinkParameterValue {
  return {
    sessionId: '', systemId: 0, componentId: 0, protocol: 'hammer',
    name: entry.name, paramType: `HAMMER_PARAM_TYPE_${TYPES.indexOf(entry.type) + 1}`,
    elementCount: entry.elementCount, valueSize: entry.valueSize, value: entry.value,
    paramIndex: 0, paramCount: 0, timestampMs: 0,
  };
}

export function parseParameterProfile(content: string): ParameterProfile {
  if (new TextEncoder().encode(content).length > 4 * 1024 * 1024) throw new Error('Parameter file exceeds 4 MiB.');
  let input: unknown;
  try { input = JSON.parse(content); } catch { throw new Error('Parameter file is not valid JSON.'); }
  if (!object(input) || (input.format !== 'uav-gcs-parameter-diff' && input.format !== 'uav-gcs-parameters')
    || input.version !== 1 || input.protocol !== 'hammer') {
    throw new Error('Unsupported parameter file format or version.');
  }
  if (typeof input.createdAt !== 'string' || !Number.isFinite(Date.parse(input.createdAt))
    || input.metadataHash !== null && typeof input.metadataHash !== 'string'
    || !Array.isArray(input.parameters) || input.parameters.length > MAX_PARAMETERS) {
    throw new Error('Invalid parameter file header or parameter list.');
  }
  const names = new Set<string>();
  const parameters = input.parameters.map(value => {
    const entry = validateEntry(value);
    if (names.has(entry.name)) throw new Error(`Duplicate parameter: ${entry.name}.`);
    names.add(entry.name);
    return entry;
  });
  return { format: input.format, version: input.version, protocol: input.protocol,
    createdAt: input.createdAt, metadataHash: input.metadataHash, parameters };
}

export function sameProfileValue(a: ParameterValue, b: ParameterValue, float32: boolean): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => sameProfileValue(value, b[index], float32));
  }
  if (float32 && (typeof a === 'number' || a === '-0') && (typeof b === 'number' || b === '-0')) {
    return Object.is(Math.fround(Number(a)), Math.fround(Number(b)));
  }
  return a === b;
}

export function createParameterProfile(
  params: MavlinkParameterValue[],
  metadataHash: string | null,
  scope: ParameterExportScope = 'differences',
): ParameterProfile {
  const parameters: ProfileParameter[] = [];
  for (const param of params) {
    if (param.protocol !== 'hammer' || param.readError || param.value === null) {
      throw new Error(`${param.name}: current value is unavailable. Refresh before saving a file.`);
    }
    const type = parameterType(param);
    if (scope === 'differences') {
      if (param.metadata?.defaultValue === undefined || param.metadata.defaultValue === null) {
        throw new Error(`${param.name}: the device did not provide a default value.`);
      }
      if (sameProfileValue(param.value, param.metadata.defaultValue, type === 'float32')) continue;
    }
    parameters.push(validateEntry({ name: param.name, type, elementCount: param.elementCount,
      valueSize: param.valueSize, value: hammerParameterWireValue(param.value) }));
  }
  const format = scope === 'all' ? 'uav-gcs-parameters' : 'uav-gcs-parameter-diff';
  return parseParameterProfile(JSON.stringify({ format, version: 1, protocol: 'hammer',
    createdAt: new Date().toISOString(), metadataHash, parameters }));
}

export interface ProfileRestoreWrite {
  parameterId: number;
  name: string;
  value: ParameterValue;
  current: ParameterValue;
}
export interface ProfileRestoreRow {
  entry: ProfileParameter;
  current?: ParameterValue;
  issue?: string;
  write?: ProfileRestoreWrite;
  rebootRequired: boolean;
}
export interface ProfileRestorePlan {
  rows: ProfileRestoreRow[];
  writes: ProfileRestoreWrite[];
  issues: string[];
  unchangedReadOnly: number;
  rebootRequired: boolean;
}

export function planProfileRestore(profile: ParameterProfile, params: MavlinkParameterValue[]): ProfileRestorePlan {
  const byName = new Map<string, MavlinkParameterValue[]>();
  for (const param of params) byName.set(param.name, [...(byName.get(param.name) ?? []), param]);
  const plan: ProfileRestorePlan = { rows: [], writes: [], issues: [], unchangedReadOnly: 0, rebootRequired: false };
  for (const entry of profile.parameters) {
    const matches = byName.get(entry.name) ?? [];
    const param = matches[0];
    const row: ProfileRestoreRow = { entry, current: param?.value, rebootRequired: Boolean(param?.metadata?.rebootRequired) };
    let issue: string | undefined;
    if (!param) issue = 'not found on this device';
    else if (matches.length !== 1) issue = 'ambiguous parameter name';
    else if (param.protocol !== 'hammer' || param.parameterId === undefined || parameterType(param) !== entry.type
      || param.elementCount !== entry.elementCount || param.valueSize !== entry.valueSize) issue = 'type or array size has changed';
    else if (param.readError || param.value === null) issue = 'current value could not be read';
    else if (param.metadata?.readOnly || entry.valueSize > 224) {
      if (sameProfileValue(param.value, entry.value, entry.type === 'float32')) plan.unchangedReadOnly++;
      else issue = 'read-only parameter differs from the file';
    } else {
      try {
        const value = parseParameterDraft(param, param.metadata ?? {}, parameterDraft(entry.value));
        row.write = { parameterId: param.parameterId, name: param.name, value: hammerParameterWireValue(value), current: hammerParameterWireValue(param.value) };
        plan.writes.push(row.write);
        plan.rebootRequired ||= Boolean(param.metadata?.rebootRequired);
      } catch (error) { issue = error instanceof Error ? error.message : String(error); }
    }
    if (issue) {
      row.issue = issue;
      plan.issues.push(`${entry.name}: ${issue}.`);
    }
    plan.rows.push(row);
  }
  if (plan.writes.length > MAX_PROFILE_BATCH) plan.issues.push(`A single load supports at most ${MAX_PROFILE_BATCH} writable parameters.`);
  return plan;
}
