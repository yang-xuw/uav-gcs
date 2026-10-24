import type { ParameterScalar, ParameterValue } from './parameters';
import type { MavlinkParameterValue } from './session';

export type ActuatorKind = 'motor' | 'servo';
export interface ActuatorSelection { kind: ActuatorKind; index: number }
export type Vec3 = [number, number, number];
export type ActuatorValues = Record<number, ParameterValue>;
export interface ActuatorField {
  id: number; name: string; label: string; type: 1 | 3 | 6; count: number;
  min?: number; max?: number; unit?: string; normalized?: boolean; choices?: number[];
  restart: boolean; owner?: ActuatorSelection;
}
type FieldDefinition = Omit<ActuatorField, 'name' | 'owner' | 'count'> & { count?: number };
export const COMMON_FIELDS = {
  motorCount: { id: 0x0320, name: 'motor.count', label: 'Motors', type: 3, count: 1, min: 0, max: 16, restart: true },
  servoCount: { id: 0x0321, name: 'servo.count', label: 'Servos', type: 3, count: 1, min: 0, max: 16, restart: true },
  dshot: { id: 0x0302, name: 'motor.dshot_rate', label: 'DShot rate', type: 3, count: 1, choices: [150, 300, 600, 1200], restart: true },
  updateRate: { id: 0x0303, name: 'actuator.update_rate_hz', label: 'Output processing rate', type: 3, count: 1, min: 50, max: 2000, unit: 'Hz', restart: true },
  timeout: { id: 0x0304, name: 'actuator.timeout_ms', label: 'Command timeout', type: 3, count: 1, min: 5, max: 1000, unit: 'ms', restart: true },
} satisfies Record<string, ActuatorField>;
export const MOTOR_FIELDS = {
  port: { id: 0x0640, label: 'Output port', type: 3, min: 0, max: 32, restart: true },
  position: { id: 0x0800, label: 'Position', type: 6, count: 3, unit: 'm', restart: false },
  direction: { id: 0x0810, label: 'Thrust direction', type: 6, count: 3, normalized: true, restart: false },
  km: { id: 0x0820, label: 'Reaction torque / thrust', type: 6, unit: 'm', restart: false },
  tilt_servos: { id: 0x0830, label: 'Tilt chain', type: 3, count: 16, min: 0, max: 16, restart: false },
  tilt_ratios: { id: 0x0840, label: 'Transmission ratios', type: 6, count: 16, restart: false },
  tilt_axes: { id: 0x0850, label: 'Tilt axes', type: 6, count: 48, restart: false },
  tilt_origins: { id: 0x0860, label: 'Tilt origins', type: 6, count: 48, unit: 'm', restart: false },
} satisfies Record<string, FieldDefinition>;
export const SERVO_FIELDS = {
  port: { id: 0x0660, label: 'Output port', type: 3, min: 0, max: 32, restart: true },
  frequency_hz: { id: 0x0540, label: 'PWM frequency', type: 3, min: 20, max: 500, unit: 'Hz', restart: true },
  angle_min_deg: { id: 0x0560, label: 'Minimum angle', type: 6, min: -360, max: 0, unit: '°', restart: true },
  angle_max_deg: { id: 0x0580, label: 'Maximum angle', type: 6, min: 0, max: 360, unit: '°', restart: true },
  pulse_min_us: { id: 0x05a0, label: 'Minimum pulse', type: 3, min: 500, max: 2500, unit: 'μs', restart: true },
  pulse_max_us: { id: 0x05c0, label: 'Maximum pulse', type: 3, min: 500, max: 3000, unit: 'μs', restart: true },
  trim_deg: { id: 0x05e0, label: 'Trim', type: 6, min: -90, max: 90, unit: '°', restart: true },
  rate_limit_deg_s: { id: 0x0600, label: 'Angle rate limit', type: 6, min: 0, max: 5000, unit: '°/s', restart: true },
  reverse: { id: 0x0620, label: 'Reverse output', type: 1, restart: true },
} satisfies Record<string, FieldDefinition>;

export function actuatorFields(owner: ActuatorSelection): ActuatorField[] {
  const definitions: Record<string, FieldDefinition> = owner.kind === 'motor' ? MOTOR_FIELDS : SERVO_FIELDS;
  return Object.entries(definitions).map(([key, field]) => ({ ...field, id: field.id + owner.index,
    count: field.count ?? 1, name: `${owner.kind}.output[${owner.index}].${key}`, owner }));
}
export const ACTUATOR_FIELDS: ActuatorField[] = [
  ...Object.values(COMMON_FIELDS),
  ...Array.from({ length: 16 }, (_, index) => actuatorFields({ kind: 'motor', index })).flat(),
  ...Array.from({ length: 16 }, (_, index) => actuatorFields({ kind: 'servo', index })).flat(),
];
export const ACTUATOR_FIELD_BY_ID = new Map(ACTUATOR_FIELDS.map(field => [field.id, field]));
export const actuatorCode = (owner: ActuatorSelection) => `${owner.kind === 'motor' ? 'M' : 'S'}${owner.index + 1}`;
export const actuatorName = (owner: ActuatorSelection) => `${owner.kind === 'motor' ? 'Motor' : 'Servo'} ${owner.index + 1}`;
export const sameActuator = (a: ActuatorSelection | null, b: ActuatorSelection | null) => a?.kind === b?.kind && a?.index === b?.index;
export function fieldId(owner: ActuatorSelection, key: string): number {
  const fields: Record<string, FieldDefinition> = owner.kind === 'motor' ? MOTOR_FIELDS : SERVO_FIELDS;
  return fields[key].id + owner.index;
}
export function fieldMatches(field: ActuatorField, param: MavlinkParameterValue): boolean {
  return param.protocol === 'hammer' && param.parameterId === field.id && param.name === field.name
    && param.paramType === `HAMMER_PARAM_TYPE_${field.type}` && param.elementCount === field.count
    && param.valueSize === field.count * (field.type === 1 ? 1 : 4) && !param.readError && !param.metadata?.readOnly;
}
export function sameActuatorValue(id: number, a: ParameterValue | undefined, b: ParameterValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => sameActuatorValue(id, value, b[index]));
  if (typeof a === 'number' && typeof b === 'number' && ACTUATOR_FIELD_BY_ID.get(id)?.type === 6) return Math.fround(a) === Math.fround(b);
  return a === b;
}
export interface BoardProfile {
  id: string; label: string; maxMotors: number;
  groups: Array<{ name: string; ports: number[]; motorPorts: number[] }>;
}
export const ACTUATOR_BOARDS: BoardProfile[] = [{
  id: 'h743-v1c', label: 'H743-V1C', maxMotors: 4,
  groups: [
    { name: 'TIM1', ports: [1, 2, 3, 4], motorPorts: [1, 2, 3, 4] },
    { name: 'TIM3', ports: [5, 6, 7, 8], motorPorts: [5, 6, 7, 8] },
    { name: 'TIM4', ports: [9, 10, 11, 12], motorPorts: [9, 10, 11] },
  ],
}];
export type EditableVec3 = [ParameterScalar, ParameterScalar, ParameterScalar];
export interface TiltChainEntry { servo: number; ratio: ParameterScalar; axis: EditableVec3; origin: EditableVec3 }
export interface MotorJoint { servo: number; ratio: number; axis: Vec3; origin: Vec3 }
export interface MotorConfiguration { index: number; port: number; position: Vec3; direction: Vec3; km: number; joints: MotorJoint[] }
export interface ServoConfiguration {
  index: number; port: number; frequency: number; min: number; max: number; pulseMin: number; pulseMax: number;
  trim: number; rate: number; reverse: boolean;
}
export interface ActuatorConfiguration { motors: MotorConfiguration[]; servos: ServoConfiguration[]; dshot: number }
export interface ActuatorIssue { fieldIds: number[]; message: string; owner?: ActuatorSelection }
export interface ActuatorDraft {
  base: ActuatorValues; edits: ActuatorValues; signature: string; generation: number; board: string | null;
  selected: ActuatorSelection | null; view: 'layout' | 'outputs';
  preview: Record<number, number>; needsRestart: boolean;
}
export interface VehicleConfigurationState {
  targets: Record<string, ActuatorDraft>;
}
