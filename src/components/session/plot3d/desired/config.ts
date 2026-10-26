import type { PlotMessageOption } from '../../../../models/plot';
import type { DesiredAttitudeReference, DesiredPositionReference, DesiredPoseReferences, DesiredReferenceTiming } from '../../../../models/spatialPlot';
import { nativeMavlinkMessageName } from '../../../../services/mavlink/common/spatialConventions';
import { attitudeKeys, positionKeys } from '../config';

export function desiredMetadata(message: PlotMessageOption, kind: 'position' | 'attitude'): DesiredReferenceTiming {
  const name = nativeMavlinkMessageName(message);
  const find = (field: string) => message.fields.find(option => option.fieldKey === field || option.fieldKey.endsWith(`.${field}`))?.channelKey;
  const clock = find('time_boot_ms');
  if (name === 'POSITION_TARGET_LOCAL_NED' && kind === 'position' || name === 'ATTITUDE_TARGET' && kind === 'attitude') {
    const base = message.fields[0]?.channelKey.slice(0, message.fields[0].channelKey.lastIndexOf('.') + 1) ?? '';
    const mask = find('type_mask') ?? `${base}type_mask`;
    return { clock, validity: kind === 'position' ? { kind: 'mavlink-position', mask, frame: find('coordinate_frame') ?? `${base}coordinate_frame` }
      : { kind: 'mavlink-attitude', mask } };
  }
  return { clock };
}

export function desiredReferenceKeys(reference: DesiredPositionReference | DesiredAttitudeReference | null | undefined): string[] {
  if (!reference) return [];
  const values = 'kind' in reference ? attitudeKeys(reference) : positionKeys(reference);
  if (!values.length || values.some(key => !key)) return [];
  const validity = reference.validity;
  return [...values, ...(validity ? [validity.mask, ...('frame' in validity ? [validity.frame] : [])] : []), ...(reference.clock ? [reference.clock] : [])];
}

export const desiredBindingKey = (config: DesiredPoseReferences | undefined) => JSON.stringify([
  desiredReferenceKeys(config?.position), config?.position?.validity, desiredReferenceKeys(config?.attitude), config?.attitude?.kind, config?.attitude?.validity,
]);
