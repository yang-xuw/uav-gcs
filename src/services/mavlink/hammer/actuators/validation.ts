import { ACTUATOR_FIELD_BY_ID, COMMON_FIELDS, MOTOR_FIELDS, SERVO_FIELDS, actuatorCode, fieldId,
  type ActuatorIssue, type ActuatorValues, type ActuatorCapabilities } from '../../../../models/mavlink/hammer/actuators';
import { actuatorConfiguration, activeSelections, relevantFields } from './configuration';
import type { MavlinkParameterValue } from '../../../../models/session';
import { actuatorProtocol, dshotOptions, groupAssignments, groupConflicts, outputAssignments } from './capabilities';

export function validateActuators(values: ActuatorValues, edits: ActuatorValues, capabilities: ActuatorCapabilities | undefined, parameters: MavlinkParameterValue[] = []): ActuatorIssue[] {
  const issues: ActuatorIssue[] = [];
  const metadata = new Map(parameters.map(param => [param.parameterId, param.metadata]));
  const add = (fieldIds: number[], message: string) => issues.push({ fieldIds, message, owner: ACTUATOR_FIELD_BY_ID.get(fieldIds[0])?.owner });
  for (const field of relevantFields(values, edits)) {
    const raw = values[field.id], array = Array.isArray(raw) ? raw : [raw];
    if ((field.count > 1) !== Array.isArray(raw) || array.length !== field.count) { add([field.id], `${field.name}: expected ${field.count} element(s).`); continue; }
    const valid = array.every(value => field.type === 1 ? typeof value === 'boolean' : typeof value === 'number' && Number.isFinite(value)
      && (field.type !== 3 || Number.isInteger(value) && value >= 0 && value <= 0xffffffff)
      && (field.type !== 6 || Number.isFinite(Math.fround(value)))
      && (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max));
    if (!valid) { add([field.id], `${field.name}: invalid value.`); continue; }
    const limits = metadata.get(field.id);
    if (field.type !== 1 && limits) {
      for (const [name, limit] of [['minimum', limits.min], ['maximum', limits.max]] as const) {
        if (array.some((value, index) => { const bound = Array.isArray(limit) ? limit[index] : limit; return typeof value === 'number' && typeof bound === 'number' && (name === 'minimum' ? value < bound : value > bound); })) add([field.id], `${field.name}: value exceeds the device's ${name}.`);
      }
      if (limits.normLimits && field.count > 1) {
        const norm = Math.hypot(...array as number[]), [min, max] = limits.normLimits;
        if (min != null && norm < min || max != null && norm > max) add([field.id], `${field.name}: vector norm exceeds the device's limits.`);
      }
    }
    if (field.normalized) {
      const norm = Math.hypot(...array as number[]);
      if (norm < .999 || norm > 1.001) add([field.id], `${field.name}: direction must have unit length.`);
    }
  }
  const config = actuatorConfiguration(values);
  if (config.motors.length || edits[COMMON_FIELDS.dshot.id] !== undefined) {
    const options = dshotOptions(parameters);
    if (!options.length) add([COMMON_FIELDS.dshot.id], 'The device did not provide DShot rate options.');
    else if (!options.some(option => option.value === config.dshot)) add([COMMON_FIELDS.dshot.id], 'Choose a DShot rate reported by the device.');
  }
  for (const motor of config.motors) {
    const seen = new Set<number>(); let ended = false;
    motor.joints.forEach((joint, slot) => {
      const servo = joint.servo;
      if (servo === 0) { ended = true; return; }
      if (ended || !Number.isInteger(servo) || servo < 1 || servo > config.servos.length || seen.has(servo)) {
        add([MOTOR_FIELDS.tilt_servos.id + motor.index], `M${motor.index + 1}: tilt chain must contain unique enabled servos followed by zeros.`);
      }
      if (!Number.isFinite(joint.ratio) || joint.ratio === 0) add([MOTOR_FIELDS.tilt_ratios.id + motor.index], `M${motor.index + 1}: every active transmission ratio must be finite and nonzero.`);
      const norm = Math.hypot(...joint.axis);
      if (!Number.isFinite(norm) || norm < .999 || norm > 1.001) add([MOTOR_FIELDS.tilt_axes.id + motor.index], `M${motor.index + 1} · tilt ${slot + 1}: rotation axis must have unit length.`);
      if (!joint.origin.every(Number.isFinite)) add([MOTOR_FIELDS.tilt_origins.id + motor.index], `M${motor.index + 1} · tilt ${slot + 1}: axis origin must contain finite coordinates.`);
      seen.add(servo);
    });
  }
  for (const servo of config.servos) {
    const ids = (keys: Array<keyof typeof SERVO_FIELDS>) => keys.map(key => SERVO_FIELDS[key].id + servo.index);
    const label = `S${servo.index + 1}`;
    if (!(servo.frequency > 0)) add(ids(['frequency_hz']), `${label}: PWM frequency must be positive.`);
    if (servo.min >= servo.max) add(ids(['angle_min_deg', 'angle_max_deg']), `${label}: minimum angle must be below maximum angle.`);
    if (servo.pulseMin >= servo.pulseMax) add(ids(['pulse_min_us', 'pulse_max_us']), `${label}: minimum pulse must be below maximum pulse.`);
    if (servo.pulseMax > Math.floor(1e6 / servo.frequency)) add(ids(['pulse_max_us', 'frequency_hz']), `${label}: maximum pulse exceeds the ${Math.floor(1e6 / servo.frequency)} μs PWM period.`);
    if (Math.abs(servo.trim) > servo.max - servo.min) add(ids(['trim_deg', 'angle_min_deg', 'angle_max_deg']), `${label}: trim exceeds the angle span.`);
  }
  if (!capabilities) { add([], 'Device output capabilities are unavailable.'); return issues; }
  if (config.motors.length > capabilities.limits.maxDshotChannels) add([COMMON_FIELDS.motorCount.id], `The device provides ${capabilities.limits.maxDshotChannels} DShot channels in total.`);
  const owners = activeSelections(config), assigned = new Map<number, typeof owners[number]>();
  for (const owner of owners) {
    const id = fieldId(owner, 'port'), port = values[id];
    const available = capabilities.ports.find(candidate => candidate.id === port);
    if (!available?.protocols.includes(actuatorProtocol(owner.kind))) { add([id], `${actuatorCode(owner)}: select an available ${owner.kind === 'motor' ? 'DShot' : 'PWM'} output.`); continue; }
    const other = assigned.get(Number(port));
    if (other && capabilities.limits.exclusivePorts) add([id, fieldId(other, 'port')], `${available.name} is assigned to both ${actuatorCode(other)} and ${actuatorCode(owner)}.`);
    assigned.set(Number(port), owner);
  }
  const assignments = outputAssignments(config);
  for (const group of capabilities.groups) {
    const occupants = groupAssignments(capabilities, group, assignments), conflicts = groupConflicts(group, occupants);
    if (conflicts.mixedProtocol) {
      add(occupants.map(item => fieldId(item.owner, 'port')), `Group ${group.id}: DShot motors and PWM servos cannot share this group.`);
    }
    if (conflicts.unequalRates.includes('pwm')) add(occupants.filter(item => item.protocol === 'pwm').map(item => SERVO_FIELDS.frequency_hz.id + item.owner.index), `Group ${group.id}: PWM frequency must match.`);
  }
  return issues;
}
