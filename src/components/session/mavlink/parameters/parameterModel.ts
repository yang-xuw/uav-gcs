import type { ParameterMetadata, ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { PX4_PARAMETER_FALLBACK_GROUP } from '../../../../data/px4ParameterMetadata';
import { formatMavlinkParamValue } from '../../../../store/session/parameterSlice';

const HAMMER_TYPES: Record<string, string> = { '1': 'bool', '2': 'int32', '3': 'uint32', '4': 'int64', '5': 'uint64', '6': 'float32', '7': 'bytes', '8': 'string' };
export function parameterType(param: MavlinkParameterValue): string {
  return param.protocol === 'hammer' ? HAMMER_TYPES[param.paramType.replace('HAMMER_PARAM_TYPE_', '')] ?? 'unknown'
    : param.paramType.replace('MAV_PARAM_TYPE_', '').replace('REAL', 'FLOAT').toLowerCase();
}
export function parameterTypeLabel(param: MavlinkParameterValue): string {
  const type = parameterType(param);
  return `${type}${(param.elementCount ?? 1) > 1 || type === 'bytes' ? `[${param.elementCount}]` : ''}`;
}
export function parameterEditable(param: MavlinkParameterValue, metadata: ParameterMetadata): boolean {
  return param.value !== null && !param.readError && !metadata.readOnly
    && (param.protocol === 'hammer' ? (param.valueSize ?? 0) <= 224 : !['uint64', 'int64', 'float64'].includes(parameterType(param)));
}
export function displayParameterValue(param: MavlinkParameterValue, metadata: ParameterMetadata): string {
  if (!metadata.values?.length) return formatMavlinkParamValue(param.value);
  const display = (value: ParameterValue): string => {
    const option = metadata.values?.find(item => typeof item.value === 'number' && typeof value === 'number'
      ? Math.abs(item.value - value) <= 1e-6 : item.value === value);
    const text = formatMavlinkParamValue(value);
    return option ? `${option.label} (${text})` : text;
  };
  return Array.isArray(param.value) ? `[${param.value.map(display).join(', ')}]` : display(param.value);
}
export function parameterGroupParts(param: MavlinkParameterValue, metadata: ParameterMetadata): string[] {
  if (metadata.group) return [metadata.group];
  if (param.protocol !== 'hammer') return [PX4_PARAMETER_FALLBACK_GROUP];
  const parts = param.name.split(/[./:_]+/).filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1) : ['General'];
}
export interface ParameterGroup { path: string; label: string; count: number; children: ParameterGroup[] }
export function parameterGroups(params: MavlinkParameterValue[], metadata: (param: MavlinkParameterValue) => ParameterMetadata): ParameterGroup[] {
  const roots: ParameterGroup[] = [];
  const nodes = new Map<string, ParameterGroup>();
  for (const param of params) {
    let siblings = roots;
    const parts = parameterGroupParts(param, metadata(param));
    for (let depth = 0; depth < parts.length; depth++) {
      const path = parts.slice(0, depth + 1).join('/');
      let group = nodes.get(path);
      if (!group) { group = { path, label: parts[depth], count: 0, children: [] }; siblings.push(group); nodes.set(path, group); }
      group.count++; siblings = group.children;
    }
  }
  const clean = (groups: ParameterGroup[], depth: number): ParameterGroup[] => groups
    .filter(group => depth === 0 || group.count > 1)
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    .map(group => ({ ...group, children: clean(group.children, depth + 1) }));
  return clean(roots, 0);
}
export function matchesParameter(param: MavlinkParameterValue, metadata: ParameterMetadata, query: string): boolean {
  return !query || [param.name, formatMavlinkParamValue(param.value), metadata.summary, metadata.description, metadata.unit,
    parameterGroupParts(param, metadata).join('/'), metadata.values?.map(item => item.label).join(' ')].some(value => value?.toLowerCase().includes(query));
}
export function parameterDraft(value: ParameterValue): string {
  return Array.isArray(value) ? JSON.stringify(value) : value === null ? '' : String(value);
}

export function parseParameterDraft(param: MavlinkParameterValue, metadata: ParameterMetadata, draft: string): ParameterValue {
  const type = parameterType(param);
  const array = (param.elementCount ?? 1) > 1 && type !== 'string' || type === 'bytes';
  let input: unknown;
  if (array) { try { input = JSON.parse(draft); } catch { throw new Error('Enter the complete array, for example [0, 0, 0].'); } }
  else input = draft;
  const scalar = (input: unknown): string | number | boolean => {
    if (type === 'string') {
      if (typeof input !== 'string' || input.includes('\0')) throw new Error('Enter a string without NUL characters.');
      if (new TextEncoder().encode(input).length >= (param.valueSize ?? Infinity)) throw new Error('The string needs room for its NUL terminator.');
      return input;
    }
    if (type === 'bool') {
      if (input === true || input === 'true') return true;
      if (input === false || input === 'false') return false;
      throw new Error('Use true or false.');
    }
    if (type === 'int64' || type === 'uint64') {
      if (typeof input !== 'string' || !/^[+-]?\d+$/.test(input.trim())) throw new Error('64-bit integers must be decimal strings; quote each element in an array.');
      const value = BigInt(input.trim()), signed = type === 'int64';
      if (value < (signed ? -(1n << 63n) : 0n) || value > (signed ? (1n << 63n) - 1n : (1n << 64n) - 1n)) throw new Error(`${type} value is out of range.`);
      return value.toString();
    }
    if ((typeof input !== 'string' && typeof input !== 'number') || typeof input === 'string' && !input.trim()) throw new Error('Enter a numeric value.');
    const value = Number(input);
    if (!Number.isFinite(value)) throw new Error('The value must be finite.');
    if (!type.startsWith('float')) {
      if (!Number.isSafeInteger(value)) throw new Error('An exact integer is required.');
      const bits = type === 'bytes' ? 8 : Number(type.match(/\d+/)?.[0] ?? 32), unsigned = type.startsWith('u') || type === 'bytes';
      if (value < (unsigned ? 0 : -(2 ** (bits - 1))) || value > (unsigned ? 2 ** bits - 1 : 2 ** (bits - 1) - 1)) throw new Error(`${type} value is out of range.`);
    } else if (type === 'float32' && !Number.isFinite(Math.fround(value))) throw new Error('FLOAT32 value is out of range.');
    return value;
  };
  if (array && (!Array.isArray(input) || input.length !== param.elementCount)) throw new Error(`Enter exactly ${param.elementCount} elements.`);
  const values = array ? (input as unknown[]).map(scalar) : [scalar(input)];
  for (const [index, value] of values.entries()) {
    if (typeof value === 'boolean' || type === 'string') continue;
    for (const [name, limit] of [['Minimum', metadata.min], ['Maximum', metadata.max]] as const) {
      const bound = Array.isArray(limit) ? limit[index] : limit;
      if (bound === undefined || bound === null) continue;
      const a = type.endsWith('64') && !type.startsWith('float') ? BigInt(String(value)) : Number(value);
      const b = typeof a === 'bigint' ? BigInt(String(bound)) : Number(bound);
      if (name === 'Minimum' ? a < b : a > b) throw new Error(`${name} for element ${index} is ${String(bound)}.`);
    }
  }
  if (metadata.normLimits && values.every(value => typeof value === 'number')) {
    const norm = Math.hypot(...values as number[]);
    const [minimum, maximum] = metadata.normLimits;
    if (minimum !== null && norm < minimum) throw new Error(`Vector norm must be at least ${minimum}.`);
    if (maximum !== null && norm > maximum) throw new Error(`Vector norm must be at most ${maximum}.`);
  }
  return array ? values : values[0];
}
