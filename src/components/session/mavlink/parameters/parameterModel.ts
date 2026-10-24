import type { ParameterMetadata, ParameterValue } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { PX4_PARAMETER_FALLBACK_GROUP } from '../../../../data/px4ParameterMetadata';
import { formatMavlinkParamValue } from '../../../../store/session/parameterSlice';

import { parameterType } from '../../../../services/parameters/valueDraft';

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
