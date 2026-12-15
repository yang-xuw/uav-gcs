import { ACTUATOR_FIELDS } from '../../models/mavlink/hammer/actuators';
import type { NumericConfigurationSnapshot, ParameterValues } from '../../models/mavlink/hammer/parameterConfiguration';
import { RADIO_FIELDS } from '../../models/mavlink/hammer/radio';
import { TUNING_FIELDS } from '../../models/mavlink/hammer/tuning';
import { parameterSourceKey, type ParameterScalar } from '../../models/parameters';
import type { MavlinkParameterValue } from '../../models/session';
import { useSessionStore } from '../../store/useSessionStore';
import { captureDeviceGeometry } from '../mavlink/actuationGeometry';
import { actuatorConfiguration, actuatorSnapshot } from '../mavlink/hammer/actuators/configuration';
import { geometryFromParameters } from '../mavlink/hammer/actuators/geometry';
import { validateActuators } from '../mavlink/hammer/actuators/validation';
import { numericConfigurationIssues, numericConfigurationSnapshot } from '../mavlink/hammer/parameters/numericConfiguration';
import { readProfileDevice } from '../mavlink/hammer/parameters/profileActions';
import { radioSnapshot, validateRadio } from '../mavlink/hammer/radio/configuration';
import { hammerParameterWireValue } from '../mavlink/parameters/valueDraft';
import {
  applyDeviceBatch, hammerDeviceContext, parameterValueSchema, readParameterValue, validatedParameterValue, type DeviceBatch,
} from './deviceParameters';
import { deviceIdentity, deviceSchema, pageInputs, pageOf, pagingProperties, requireDevice, stringInput, type DeviceIdentity } from './deviceTarget';
import type { AutomationTool } from './types';

const AREAS = ['actuator', 'radio', 'tuning'] as const;
type Area = typeof AREAS[number];
type Change = { name: string; value: ParameterScalar | ParameterScalar[]; };
const areaSchema = { type: 'string', enum: AREAS };
const changesSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 512,
  items: {
    type: 'object', properties: { name: { type: 'string', minLength: 1 }, value: parameterValueSchema },
    required: ['name', 'value'], additionalProperties: false,
  },
};

function configurationArea(input: unknown): Area {
  const area = AREAS.find(area => input === area);
  if (!area) throw new Error('Select actuator, radio, or tuning configuration.');
  return area;
}

function configurationChanges(input: unknown): Change[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 512) throw new Error('Select between 1 and 512 configuration fields.');
  const seenNames = new Set<string>();
  return input.map(change => {
    if (change === null || typeof change !== 'object' || Array.isArray(change)
      || !Object.hasOwn(change, 'name') || !Object.hasOwn(change, 'value') || Object.keys(change).length !== 2) {
      throw new Error('Each change must specify a parameter name and a value.');
    }
    const name = stringInput(change.name, 'parameter name');
    if (seenNames.has(name)) throw new Error(`Duplicate configuration field ${name}.`);
    seenNames.add(name);
    return { name, value: readParameterValue(change.value) };
  });
}

function actuatorDefinitions(params: MavlinkParameterValue[]) {
  const snapshot = actuatorSnapshot(params);
  const byId = new Map(params.map(param => [param.parameterId, param]));
  return {
    snapshot,
    bindings: ACTUATOR_FIELDS.map(field => ({ name: field.name,
      param: byId.get(field.id),
      error: Object.hasOwn(snapshot.values, field.id) ? undefined : 'Unavailable or incompatible definition',
    })),
  };
}

function numericBindings(snapshot: NumericConfigurationSnapshot, fields: Readonly<Record<string, { name: string; label: string; }>>) {
  return Object.entries(fields).map(([key, field]) => ({ ...field, ...snapshot.bindings[key] }));
}

function configurationContext(identity: DeviceIdentity, area: Area) {
  const configuration = readProfileDevice(hammerDeviceContext(identity));
  const state = useSessionStore.getState();
  requireDevice(identity, state, area);
  const definitions = state.parameterDefinitionsBySession[identity.sessionId]?.[parameterSourceKey(identity)];
  return { ...configuration, definitions };
}

function planConfiguration(identity: DeviceIdentity, area: Area, changes: Change[]) {
  const { params, metadataHash, definitions } = configurationContext(identity, area);
  if (area === 'actuator') {
    const { snapshot, bindings } = actuatorDefinitions(params);
    if (snapshot.missing.length) throw new Error(`Read complete actuator configuration. Missing: ${snapshot.missing.join(', ')}.`);
    const capabilities = definitions?.actuatorCapabilities?.value ?? undefined;
    if (!capabilities || !metadataHash) throw new Error('Read actuator output capabilities before applying configuration.');
    return planConfigurationBatch(changes, bindings, snapshot.values, metadataHash, 'configuration',
      edits => validateActuators({ ...snapshot.values, ...edits }, edits, capabilities, params));
  }

  if (area === 'radio') {
    const snapshot = radioSnapshot(params, metadataHash);
    return planConfigurationBatch(changes, numericBindings(snapshot, RADIO_FIELDS), snapshot.values, metadataHash,
      'configuration', edits => validateRadio(snapshot, edits));
  }

  const snapshot = numericConfigurationSnapshot(TUNING_FIELDS, params, metadataHash);
  return planConfigurationBatch(changes, numericBindings(snapshot, TUNING_FIELDS), snapshot.values, metadataHash, 'tuning',
    edits => numericConfigurationIssues(TUNING_FIELDS, snapshot, edits));
}

function planConfigurationBatch(
  changes: Change[],
  bindings: Array<{ name: string; param?: MavlinkParameterValue; error?: string; }>,
  values: ParameterValues,
  metadataHash: string | null,
  purpose: DeviceBatch['purpose'],
  validate: (edits: ParameterValues) => { message: string; }[],
) {
  let rebootRequired = false;
  const edits: ParameterValues = {};
  const writes = changes.map(({ name, value: input }) => {
    const binding = bindings.find(binding => binding.name === name);
    const param = binding?.param;
    if (binding?.error || param?.parameterId === undefined || !Object.hasOwn(values, param.parameterId)) {
      throw new Error(`${name}: ${binding?.error ?? 'Not a supported configuration field.'}`);
    }
    const { parameterId } = param;
    const value = validatedParameterValue(param, input);
    rebootRequired ||= Boolean(param.metadata?.rebootRequired);
    edits[parameterId] = value;
    return { name, parameterId, value: hammerParameterWireValue(value), current: hammerParameterWireValue(values[parameterId]) };
  });
  const issues = validate(edits);
  const baseline = Object.entries(values).map(([parameterId, value]) => ({ parameterId: Number(parameterId), value: hammerParameterWireValue(value) }));
  const batch: DeviceBatch = { baseline, writes, metadataHash, purpose, rebootRequired };
  return { batch, issues };
}

function readConfiguration(identity: DeviceIdentity, area: Area, offset: number, limit: number) {
  const { params, metadataHash, definitions } = configurationContext(identity, area);
  if (area === 'actuator') {
    const { snapshot, bindings } = actuatorDefinitions(params);
    return {
      metadataHash, ...pageOf(bindings, offset, limit), missing: snapshot.missing,
      configuration: snapshot.missing.length ? null : actuatorConfiguration(snapshot.values),
      outputCapabilities: definitions?.actuatorCapabilities ?? null,
    };
  }
  const bindings = area === 'radio' ? numericBindings(radioSnapshot(params, metadataHash), RADIO_FIELDS)
    : numericBindings(numericConfigurationSnapshot(TUNING_FIELDS, params, metadataHash), TUNING_FIELDS);
  return { metadataHash, ...pageOf(bindings, offset, limit) };
}

export const configurationTools: AutomationTool[] = [
  {
    name: 'device_configuration',
    description: 'Read confirmed Hammer Actuator, Radio, or Tuning field definitions and values. Values use the units of the underlying device parameters.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ area: areaSchema, ...pagingProperties }, ['area']),
    run(args) {
      const { offset, limit } = pageInputs(args);
      return readConfiguration(deviceIdentity(args), configurationArea(args.area), offset, limit);
    },
  },
  {
    name: 'device_actuator_geometry',
    description: 'Read the active Hammer motor geometry in FLU coordinates. Use snapshot format for a source-tagged model that can be applied with plot_spatial_config.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ format: { type: 'string', enum: ['geometry', 'snapshot'] } }),
    run(args) {
      const target = deviceIdentity(args);
      if (args.format === 'snapshot') {
        requireDevice(target, undefined, 'actuator');
        return captureDeviceGeometry(target.sessionId, target.generation,
          { systemId: target.systemId, componentId: target.componentId, peerId: target.peerId });
      }
      const { params } = configurationContext(target, 'actuator');
      return geometryFromParameters(params);
    },
  },
  {
    name: 'device_configuration_preview',
    description: 'Validate named Hammer configuration edits using current definitions, values, and hardware capabilities. Values use device parameter units.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ area: areaSchema, changes: changesSchema, ...pagingProperties }, ['area', 'changes']),
    run(args) {
      const { batch, issues } = planConfiguration(deviceIdentity(args), configurationArea(args.area), configurationChanges(args.changes));
      const { offset, limit } = pageInputs(args);
      const { items: changes, ...page } = pageOf(batch.writes, offset, limit);
      return { changes, ...page, rebootRequired: batch.rebootRequired, issues };
    },
  },
  {
    name: 'device_configuration_apply',
    description: 'Apply a Hammer Actuator, Radio, or Tuning batch. The application validates the complete baseline and verifies the device readback.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({ area: areaSchema, changes: changesSchema }, ['area', 'changes']),
    run(args, context) {
      const identity = deviceIdentity(args);
      const area = configurationArea(args.area);
      const changes = configurationChanges(args.changes);
      return context.startTask(`Save Hammer ${area} configuration`, task => applyDeviceBatch(identity, task, () => {
        const { batch, issues } = planConfiguration(identity, area, changes);
        if (issues.length) throw new Error(issues.map(issue => issue.message).join('\n'));
        return batch;
      }));
    },
  },
];
