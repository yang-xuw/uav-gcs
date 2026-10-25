import type { PlotMessageOption } from '../../../../models/plot';
import type { SpatialActuationConfig, MotorCommandReference, ServoCommandReference, VectorCommandReference } from '../../../../models/spatialActuation';
import { parameterSourceKey } from '../../../../models/parameters';
import { DEFAULT_VEHICLE_MODEL_ID } from '../../../../models/vehicleModels/registry';

export const defaultActuationConfig = (): SpatialActuationConfig => ({
  thrust: null, torque: null, motors: null, servos: null, model: 'generic', defaultModelId: DEFAULT_VEHICLE_MODEL_ID, geometry: null,
});

export function geometryMatchesTargets(config: SpatialActuationConfig | undefined, messages: PlotMessageOption[]): boolean {
  const source = config?.geometry?.source;
  if (!source || !config || config.model !== 'actuator') return true;
  return [config.thrust, config.torque, config.motors, config.servos].every(reference => {
    if (!reference?.enabled) return true;
    const target = messages.find(message => message.messageName === reference.messageName)?.mavlinkSource;
    return !target || parameterSourceKey(target) === parameterSourceKey(source);
  });
}

export function arrayFields(message: PlotMessageOption): { name: string; fields: string[] }[] {
  const groups = new Map<string, Map<number, string>>();
  for (const field of message.fields) {
    const key = field.fieldKey.startsWith(`${message.sourceMessageName ?? message.messageName}.`)
      ? field.fieldKey.slice((message.sourceMessageName ?? message.messageName).length + 1) : field.fieldKey;
    const match = key.match(/^(.*?)(?:_(\d+)|\[(\d+)\]|\.(\d+))$/);
    if (!match) continue;
    const index = match[4] ? Number(match[4]) - 1 : Number(match[2] ?? match[3]);
    if (index < 0) continue;
    const group = groups.get(match[1]) ?? new Map<number, string>();
    group.set(index, field.channelKey); groups.set(match[1], group);
  }
  return [...groups].flatMap(([name, indexed]) => {
    if (indexed.size > 16) return [];
    const fields = Array.from({ length: indexed.size }, (_, index) => indexed.get(index) ?? '');
    return fields.length && fields.every(Boolean) ? [{ name, fields }] : [];
  });
}

export function scalarField(message: PlotMessageOption, name: string): string {
  return message.fields.find(field => field.fieldKey === name || field.fieldKey.endsWith(`.${name}`))?.channelKey ?? '';
}

export function inferVectorCommand(message: PlotMessageOption, kind: 'thrust' | 'torque'): VectorCommandReference {
  const array = arrayFields(message).find(group => group.name === kind || group.name.endsWith(`.${kind}`));
  const fields = [0, 1, 2].map((index) => array?.fields[index] ?? scalarField(message, `${kind}.${['x', 'y', 'z'][index]}`)) as [string, string, string];
  return { enabled: true, messageName: message.messageName, clock: scalarField(message, 'time_boot_ms'),
    fields, bodyFrame: 'frd', scale: kind === 'thrust' ? .4 : .1 };
}

export function inferMotorCommand(message: PlotMessageOption): MotorCommandReference {
  const arrays = arrayFields(message);
  const array = arrays.find(group => /(^|\.)(value|motors|motor|output)$/.test(group.name)) ?? arrays[0];
  return { enabled: true, messageName: message.messageName, clock: scalarField(message, 'time_boot_ms'),
    fields: array?.fields ?? [], count: scalarField(message, 'count'), unitField: scalarField(message, 'unit'), unit: 'normalized', scale: .25 };
}

export function inferServoCommand(message: PlotMessageOption): ServoCommandReference {
  const arrays = arrayFields(message);
  const array = arrays.find(group => /(^|\.)(angle|servos|servo|output)$/.test(group.name)) ?? arrays[0];
  const unit = message.fields.find(field => field.channelKey === array?.fields[0])?.unit;
  return { enabled: true, messageName: message.messageName, clock: scalarField(message, 'time_boot_ms'),
    fields: array?.fields ?? [], count: scalarField(message, 'count'), unit: unit === 'deg' || unit === '°' ? 'deg' : 'rad' };
}

export function actuationKeys(config: SpatialActuationConfig | undefined): string[] {
  if (!config) return [];
  return [...new Set([config.thrust, config.torque, config.motors, config.servos].flatMap(reference => {
    if (!reference?.enabled || !reference.fields.length || !reference.fields.every(Boolean)) return [];
    return [...reference.fields, reference.clock, ...('count' in reference ? [reference.count] : []),
      ...('unitField' in reference ? [reference.unitField] : [])].filter(Boolean);
  }))];
}

export function actuationBindingKey(config: SpatialActuationConfig | undefined): string {
  return JSON.stringify(config && [config.thrust, config.torque, config.motors, config.servos]
    .map(reference => reference?.enabled ? [reference.messageName, reference.fields, reference.clock,
      'count' in reference ? reference.count : '', 'unitField' in reference ? reference.unitField : ''] : null));
}
