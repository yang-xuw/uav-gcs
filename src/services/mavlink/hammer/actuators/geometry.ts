import type { ActuatorGeometry } from '../../../../models/actuatorGeometry';
import { ACTUATOR_FIELDS, COMMON_FIELDS, actuatorFields, fieldMatches, type ActuatorField, type ActuatorValues } from '../../../../models/mavlink/hammer/actuators';
import type { ParameterProfile } from '../../../../models/mavlink/hammer/parameterProfile';
import type { MavlinkParameterValue } from '../../../../models/session';
import { actuatorGeometryIssue } from '../../../actuatorGeometry';
import { actuatorConfiguration, activeMotorJoints } from './configuration';

export function geometryFromParameters(params: MavlinkParameterValue[]): ActuatorGeometry {
  const byId = new Map(params.map(param => [param.parameterId, param]));
  const values: ActuatorValues = {};
  const read = (field: ActuatorField) => {
    const param = byId.get(field.id);
    if (!param || !fieldMatches(field, param, false) || param.value === null) throw new Error(`Missing geometry parameter: ${field.name}`);
    values[field.id] = param.value;
    return param.value;
  };
  const motorCount = read(COMMON_FIELDS.motorCount), servoCount = read(COMMON_FIELDS.servoCount);
  if (typeof motorCount !== 'number' || !Number.isInteger(motorCount) || motorCount < 1 || motorCount > 16
    || typeof servoCount !== 'number' || !Number.isInteger(servoCount) || servoCount < 0 || servoCount > 16) throw new Error('No valid motor geometry is configured.');
  for (let index = 0; index < motorCount; index++) {
    actuatorFields({ kind: 'motor', index }).filter(field => !field.name.endsWith('.port')).forEach(read);
  }
  const config = actuatorConfiguration(values);
  const geometry: ActuatorGeometry = {
    servoCount,
    motors: config.motors.map(({ index, position, direction, km, joints }) => ({ index, position, direction, km, joints })),
  };
  const issue = actuatorGeometryIssue(geometry);
  if (issue) throw new Error(issue);
  return { ...geometry, motors: geometry.motors.map(motor => ({ ...motor, joints: activeMotorJoints({ ...motor, port: 0 }) })) };
}

export function geometryFromProfile(profile: ParameterProfile): ActuatorGeometry {
  const definitions = new Map(ACTUATOR_FIELDS.map(field => [field.name, field]));
  const types = ['bool', 'int32', 'uint32', 'int64', 'uint64', 'float32', 'bytes', 'string'];
  const params: MavlinkParameterValue[] = profile.parameters.flatMap(entry => {
    const field = definitions.get(entry.name);
    if (!field) return [];
    return [{ sessionId: '', systemId: 0, componentId: 0, protocol: 'hammer',
      name: entry.name, parameterId: field.id, paramType: `HAMMER_PARAM_TYPE_${types.indexOf(entry.type) + 1}`,
      elementCount: entry.elementCount, valueSize: entry.valueSize,
      value: entry.type === 'float32' ? (Array.isArray(entry.value) ? entry.value.map(value => value === '-0' ? -0 : value) : entry.value === '-0' ? -0 : entry.value) : entry.value,
      paramIndex: 0, paramCount: profile.parameters.length, timestampMs: 0 }];
  });
  return geometryFromParameters(params);
}
