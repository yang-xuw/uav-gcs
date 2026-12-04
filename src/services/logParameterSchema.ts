import type { LogParameterSnapshot, LogParameterValue } from '../models/logParameters';
import { array, count, object, oneOf, optional, text, type Reader } from './archiveValidation';
import type { ParameterScalar } from '../models/parameters';
import { parameterDraft, parseParameterDraft } from './mavlink/parameters/valueDraft';

const unsigned64: Reader<string> = (value, path) => {
  const result = text(value, path);
  if (!/^\d+$/.test(result) || BigInt(result) > 0xffffffffffffffffn) throw new Error(`Invalid archive ${path}: expected uint64 text`);
  return result;
};
const scalar: Reader<ParameterScalar> = (value, path) => {
  if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error(`Invalid archive ${path}: expected a parameter value`);
};
const widths: Record<string, number> = { HAMMER_PARAM_TYPE_1: 1, HAMMER_PARAM_TYPE_2: 4, HAMMER_PARAM_TYPE_3: 4,
  HAMMER_PARAM_TYPE_4: 8, HAMMER_PARAM_TYPE_5: 8, HAMMER_PARAM_TYPE_6: 4, HAMMER_PARAM_TYPE_7: 1, HAMMER_PARAM_TYPE_8: 1 };
const valueSchema = object({ name: text, parameterId: count, protocol: oneOf('hammer'), paramType: text, elementCount: count,
  valueSize: count, readError: optional(text), value: (value: unknown, path: string) => Array.isArray(value) ? array(scalar)(value, path) : scalar(value, path) });
const parameter: Reader<LogParameterValue> = (value, path) => {
  const parameter = valueSchema(value, path);
  const width = widths[parameter.paramType];
  const kind = parameter.paramType.replace('HAMMER_PARAM_TYPE_', '');
  const isArray = kind !== '8' && (parameter.elementCount > 1 || kind === '7');
  const elements = Array.isArray(parameter.value) ? parameter.value : [parameter.value];
  if (!width || !parameter.name || parameter.parameterId < 1 || parameter.parameterId >= 65535
    || parameter.elementCount < 1 || parameter.valueSize > 4088 || parameter.elementCount * width !== parameter.valueSize
    || isArray !== Array.isArray(parameter.value) || isArray && elements.length !== parameter.elementCount
    || elements.some(element => kind === '1' ? typeof element !== 'boolean'
      : ['4', '5', '8'].includes(kind) ? typeof element !== 'string'
        : kind === '6' ? typeof element !== 'number' && !['-0', 'NaN', 'inf', '-inf'].includes(String(element))
          : typeof element !== 'number' || !Number.isInteger(element))) {
    throw new Error(`Invalid archive ${path}: inconsistent parameter type or shape`);
  }
  // Reuse the shared value rules without replacing the recorded representation.
  const safeValue = (value: ParameterScalar) => kind === '6' && ['NaN', 'inf', '-inf'].includes(String(value)) ? 0 : value;
  const checkedValue = Array.isArray(parameter.value) ? parameter.value.map(safeValue) : safeValue(parameter.value);
  try { parseParameterDraft(parameter, {}, parameterDraft(checkedValue)); }
  catch (error) { throw new Error(`Invalid archive ${path}: ${String(error)}`, { cause: error }); }
  return parameter;
};
const snapshot = object({ sessionId: text, snapshotId: unsigned64, timestampUs: unsigned64, parameters: array(parameter) });
export const logParameterSnapshotSchema: Reader<LogParameterSnapshot> = (value, path) => {
  const result = snapshot(value, path);
  const names = new Set(result.parameters.map(parameter => parameter.name));
  const ids = new Set(result.parameters.map(parameter => parameter.parameterId));
  if (!result.parameters.length || names.size !== result.parameters.length || ids.size !== result.parameters.length) {
    throw new Error(`Invalid archive ${path}: empty or duplicate parameter snapshot`);
  }
  return result;
};
