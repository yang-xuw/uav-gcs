import { ACTUATOR_FIELDS } from '../../../models/mavlink/hammer/actuators';
import { RADIO_FIELDS } from '../../../models/mavlink/hammer/radio';
import { TUNING_FIELDS } from '../../../models/mavlink/hammer/tuning';
import type { HammerFeature } from '../../../models/mavlink/vehicle';
import type { MavlinkParameterValue } from '../../../models/session';

export const HAMMER_MIN_STREAM_INTERVAL_US = 2000;

interface Binding { feature: HammerFeature; type: number; count: number; id?: number }
const bindings = new Map<string, Binding>([
  ...ACTUATOR_FIELDS.map(field => [field.name, { ...field, feature: 'actuator' as const }] as const),
  ...Object.values(RADIO_FIELDS).map(field => [field.name, { ...field, feature: 'radio' as const }] as const),
  ...Object.values(TUNING_FIELDS).map(field => [field.name, { ...field, feature: 'tuning' as const }] as const),
]);

export function hammerFeatures(params: MavlinkParameterValue[]): HammerFeature[] {
  const features = new Set<HammerFeature>();
  for (const param of params) {
    const field = bindings.get(param.name);
    if (!field || param.protocol !== 'hammer' || param.parameterId === undefined) continue;
    const width = field.type === 1 ? 1 : 4;
    if (param.paramType === `HAMMER_PARAM_TYPE_${field.type}` && param.elementCount === field.count
      && param.valueSize === field.count * width && (field.id === undefined || param.parameterId === field.id)) {
      features.add(field.feature);
    }
  }
  return [...features].sort();
}
