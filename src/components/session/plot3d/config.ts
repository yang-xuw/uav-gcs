import type { PlotMessageOption } from '../../../models/plot';
import type { AttitudeReference, PositionReference, SpatialBindings, SpatialPlotConfig } from '../../../models/spatialPlot';

export function defaultSpatialConfig(live: boolean): SpatialPlotConfig {
  return { position: null, attitude: null, timeSeconds: null, speed: 1, followLive: live, camera: null };
}

export function positionKeys(reference: PositionReference | null): string[] {
  return reference ? [reference.x, reference.y, reference.z] : [];
}

export function attitudeKeys(reference: AttitudeReference | null): string[] {
  if (!reference) return [];
  return reference.kind === 'euler'
    ? [reference.roll, reference.pitch, reference.yaw]
    : [reference.w, reference.x, reference.y, reference.z];
}

function fieldsFor(message: PlotMessageOption) {
  return message.fields.map(field => ({ ...field, name: field.displayName.toLowerCase().replace(/\s+/g, '') }));
}

function findFields(message: PlotMessageOption, candidates: string[][]): string[] | null {
  const fields = fieldsFor(message);
  for (const names of candidates) {
    const matches = names.map(name => fields.find(field => field.name === name || field.name.endsWith(`.${name}`))?.channelKey ?? '');
    if (matches.every(Boolean) && new Set(matches).size === matches.length) return matches;
  }
  return null;
}

export function inferPosition(message: PlotMessageOption): PositionReference {
  const candidates = ['position', 'pos', 'p', 'xyz'].flatMap(prefix => [
    ['x', 'y', 'z'].map(axis => `${prefix}.${axis}`), [0, 1, 2].map(index => `${prefix}[${index}]`),
  ]);
  const [x, y, z] = findFields(message, [...candidates, ['x', 'y', 'z'], ['north', 'east', 'down']]) ?? ['', '', ''];
  const unit = message.fields.find(field => field.channelKey === x)?.unit;
  return { messageName: message.messageName, x, y, z, frame: 'ned', unit: unit === 'mm' || unit === 'cm' ? unit : 'm' };
}

export function inferAttitude(message: PlotMessageOption, preferred?: 'euler' | 'quaternion'): AttitudeReference {
  const quaternion = findFields(message, [
    ...['q', 'quat', 'quaternion', 'orientation', 'q_d'].flatMap(prefix => [
      [0, 1, 2, 3].map(index => `${prefix}[${index}]`), [0, 1, 2, 3].map(index => `${prefix}_${index}`),
    ]),
    ['q1', 'q2', 'q3', 'q4'], ['qw', 'qx', 'qy', 'qz'], ['w', 'x', 'y', 'z'],
  ]);
  const base = { messageName: message.messageName, frame: 'ned' as const, bodyFrame: 'frd' as const, direction: 'body-to-world' as const };
  if (preferred === 'quaternion' || (!preferred && quaternion)) {
    const [w, x, y, z] = quaternion ?? ['', '', '', ''];
    return { ...base, kind: 'quaternion', w, x, y, z };
  }
  const [roll, pitch, yaw] = findFields(message, [
    ['roll', 'pitch', 'yaw'], ['roll_rad', 'pitch_rad', 'yaw_rad'], ['roll_deg', 'pitch_deg', 'yaw_deg'],
    ['phi', 'theta', 'psi'], ...['rpy', 'euler', 'attitude'].map(prefix => [0, 1, 2].map(index => `${prefix}[${index}]`)),
  ]) ?? ['', '', ''];
  const field = message.fields.find(candidate => candidate.channelKey === roll);
  const degrees = field?.unit === 'deg' || field?.unit === '°' || field?.fieldKey.endsWith('_deg');
  return { ...base, kind: 'euler', roll, pitch, yaw, unit: degrees ? 'deg' : 'rad' };
}

export function completeKeys(config: SpatialBindings): string[] {
  return [...new Set([positionKeys(config.position), attitudeKeys(config.attitude)]
    .filter(keys => keys.length && keys.every(Boolean)).flat())];
}
