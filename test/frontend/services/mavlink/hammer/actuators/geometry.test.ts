import { expect, it } from 'vitest';
import { geometryFromParameters, geometryFromProfile } from '@src/services/mavlink/hammer/actuators/geometry';
import { createParameterProfile } from '@src/services/mavlink/hammer/parameters/profile';
import { resolveActuatorGeometry } from '@src/services/actuatorGeometry';
import { spatialActuationSchema } from '@src/services/spatialActuationSchema';
import { defaultActuationConfig } from '@src/components/session/plot3d/actuation/config';
import { actuatorParameters } from '../../../../fixtures/actuators';

const geometryParameters = () => actuatorParameters().filter(param => /^(motor\.count|servo\.count|motor\.output\[\d+\]\.(position|direction|km|tilt_servos|tilt_ratios|tilt_axes|tilt_origins))$/.test(param.name));

it('needs only the active geometry parameters and allows read-only definitions without hardware port tables', () => {
  const params = geometryParameters().filter(param => !/output\[([4-9]|1\d)\]/.test(param.name));
  const geometry = geometryFromParameters(params.map(param => ({ ...param, metadata: { readOnly: true } })));
  expect(geometry.motors).toHaveLength(4);
  expect(geometry.servoCount).toBe(3);
  expect(geometry.motors[0].joints).toHaveLength(2);
  const position = resolveActuatorGeometry(geometry, { 0: 0, 1: Math.PI / 2, 2: 0 }).motors[0];
  expect(position.direction[0]).toBeCloseTo(1);
  expect(position.direction[2]).toBeCloseTo(0);
});

it('restores a full parameter file as geometry without requiring a live vehicle', () => {
  const params = geometryParameters();
  const snapshot = createParameterProfile(params, 'geometry-definitions', 'all');
  expect(geometryFromProfile(snapshot)).toEqual(geometryFromParameters(params));
  const missing = { ...snapshot, parameters: snapshot.parameters.filter(entry => entry.name !== 'motor.output[0].position') };
  expect(() => geometryFromProfile(missing)).toThrow('motor.output[0].position');
});

it('does not substitute missing tilt targets with zero and validates persisted joint chains', () => {
  const geometry = geometryFromParameters(geometryParameters());
  const missing = resolveActuatorGeometry(geometry, { 0: NaN, 1: 0, 2: 0 });
  expect(missing.motors).toEqual([]);
  const saved = { ...defaultActuationConfig(), model: 'actuator', geometry: {
    geometry, label: 'Loaded model', capturedAt: '2026-10-25T00:00:00.000Z', metadataHash: null,
  } };
  expect(spatialActuationSchema(JSON.parse(JSON.stringify(saved)), 'actuation')).toEqual(saved);
  const broken = structuredClone(saved);
  broken.geometry.geometry.motors[0].joints[0].servo = 16;
  expect(() => spatialActuationSchema(broken, 'actuation')).toThrow('tilt chain');
});
