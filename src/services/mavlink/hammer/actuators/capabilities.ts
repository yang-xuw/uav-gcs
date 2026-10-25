import { COMMON_FIELDS, type ActuatorCapabilities, type ActuatorConfiguration, type ActuatorGroupCapability, type ActuatorKind, type ActuatorSelection } from '../../../../models/mavlink/hammer/actuators';
import type { MavlinkParameterValue } from '../../../../models/session';

export const actuatorProtocol = (kind: ActuatorKind) => kind === 'motor' ? 'dshot' : 'pwm';
export function dshotOptions(parameters: MavlinkParameterValue[]) {
  const values = parameters.find(param => param.parameterId === COMMON_FIELDS.dshot.id)?.metadata?.values ?? [];
  return values.filter((option): option is { value: number; label: string } => typeof option.value === 'number'
    && Number.isInteger(option.value) && option.value > 0 && option.value <= 0xffffffff);
}
export interface OutputAssignment { owner: ActuatorSelection; port: number; protocol: 'pwm' | 'dshot'; rate: number }
export function outputAssignments(config: ActuatorConfiguration): OutputAssignment[] {
  return [
    ...config.motors.map(motor => ({ owner: { kind: 'motor' as const, index: motor.index }, port: motor.port, protocol: 'dshot' as const, rate: config.dshot })),
    ...config.servos.map(servo => ({ owner: { kind: 'servo' as const, index: servo.index }, port: servo.port, protocol: 'pwm' as const, rate: servo.frequency })),
  ];
}
export function groupAssignments(capabilities: ActuatorCapabilities, group: ActuatorGroupCapability, assignments: OutputAssignment[]) {
  const ports = new Set(capabilities.ports.filter(port => port.group === group.id).map(port => port.id));
  return assignments.filter(assignment => ports.has(assignment.port));
}
export function groupConflicts(group: ActuatorGroupCapability, assignments: OutputAssignment[]) {
  const mixedProtocol = group.sharedProtocol && new Set(assignments.map(item => item.protocol)).size > 1;
  const rates = new Map<string, Set<number>>();
  for (const item of assignments) { const values = rates.get(item.protocol) ?? new Set<number>(); values.add(item.rate); rates.set(item.protocol, values); }
  const unequalRates = group.sharedRate ? [...rates].filter(([, values]) => values.size > 1).map(([protocol]) => protocol) : [];
  return { mixedProtocol, unequalRates };
}
