import { loadPx4ParameterMetadataPacks, selectPx4ParameterMetadataPackAutomatically } from '../../data/px4ParameterMetadata';
import { parameterBatchActive, parameterSourceKey, type ParameterBatchProgress, type ParameterMetadata, type ParameterScalar, type ParameterValue } from '../../models/parameters';
import type { MavlinkParameterValue } from '../../models/session';
import { mavlinkParamKey } from '../../store/session/mavlinkStats';
import type { SessionState } from '../../store/session/types';
import { useSessionStore } from '../../store/useSessionStore';
import {
  cancelMavlinkParameterRefresh, cancelParameterBatch, readParameterProfileFile, saveParameterBatch, setMavlinkParam, writeParameterProfileFile,
} from '../SessionBridge';
import { MAX_PROFILE_BATCH, parseParameterProfile, planProfileRestore, type ProfileRestoreWrite } from '../mavlink/hammer/parameters/profile';
import { captureParameterProfile, readProfileDevice } from '../mavlink/hammer/parameters/profileActions';
import { parameterLinkBusy, requestParameters, type ParameterProtocolChoice } from '../mavlink/parameters/requests';
import { hammerParameterWireValue, parameterType, parseParameterDraft } from '../mavlink/parameters/valueDraft';
import { writeAutomationOutput } from './applicationFiles';
import { trackDeviceOperation } from './deviceProgress';
import {
  deviceIdentity, deviceSchema, pageInputs, pageOf, pagingProperties, requireDevice, requireDeviceHeartbeat, requireMavlinkConnection,
  stringInput, type DeviceIdentity,
} from './deviceTarget';
import { finishIncompleteTask } from './jobs';
import type { AutomationArguments, AutomationTaskContext, AutomationTool } from './types';

type ParameterEntry = { parameterId: number; value: ParameterValue; };
export interface DeviceBatch {
  baseline: ParameterEntry[];
  writes: ProfileRestoreWrite[];
  metadataHash: string | null;
  purpose?: 'configuration' | 'tuning';
  rebootRequired?: boolean;
}

const nameSchema = { type: 'string', minLength: 1, maxLength: 1024 };
const pathSchema = { type: 'string', minLength: 1 };
const scalarSchema = { type: ['boolean', 'number', 'string'] };
export const parameterValueSchema = { oneOf: [scalarSchema, { type: 'array', items: scalarSchema, maxItems: 224 }] };

export function deviceParameters(identity: DeviceIdentity, state: SessionState = useSessionStore.getState()) {
  const key = parameterSourceKey(identity);
  return Object.values(state.mavlinkParamsBySession[identity.sessionId] ?? {}).filter(param => parameterSourceKey(param) === key);
}

export function requireIdleParameters(identity: DeviceIdentity) {
  const state = useSessionStore.getState();
  requireDevice(identity, state, 'parameters');
  if (parameterLinkBusy(state, identity.sessionId, identity.peerId)) throw new Error('Wait for the current parameter operation to finish.');
  return state;
}

export function hammerDeviceContext(identity: DeviceIdentity) {
  if (requireDevice(identity).family !== 'hammer') throw new Error('This operation requires a confirmed Hammer device.');
  return { sessionId: identity.sessionId, generation: identity.generation, target: identity, peerConnectedAtMs: identity.peerConnectedAtMs };
}

function scalarValue(value: unknown): value is ParameterScalar {
  return typeof value === 'number' && Number.isFinite(value) || typeof value === 'string' || typeof value === 'boolean';
}

export function readParameterValue(value: unknown): ParameterScalar | ParameterScalar[] {
  if (scalarValue(value)) return value;
  if (Array.isArray(value) && value.length <= 224 && value.every(scalarValue)) return value;
  throw new Error('Provide a scalar parameter value or a complete array.');
}

function parameterInputDraft(param: MavlinkParameterValue, value: ParameterScalar | ParameterScalar[]) {
  const type = parameterType(param);
  const values = Array.isArray(value) ? value : [value];
  const isArray = type === 'bytes' || type !== 'string' && (param.elementCount ?? 1) > 1;
  if (Array.isArray(value) !== isArray) throw new Error(isArray ? 'Provide the complete parameter array.' : 'Provide a scalar parameter value.');
  if (type === 'string' && values.every(item => typeof item === 'string')
    || type === 'bool' && values.every(item => typeof item === 'boolean')
    || (type === 'int64' || type === 'uint64') && values.every(item => typeof item === 'string')
    || (type === 'float32' || type === 'float64') && values.every(item => typeof item === 'number' || item === '-0')
    || /^(u?int(?:8|16|32)|bytes)$/.test(type) && values.every(item => typeof item === 'number')) {
    const wire = hammerParameterWireValue(value);
    return Array.isArray(wire) ? JSON.stringify(wire) : String(wire);
  }
  throw new Error(`Provide a value of type ${type}. Use decimal strings for 64-bit integers.`);
}

export function validatedParameterValue(
  param: MavlinkParameterValue,
  value: ParameterScalar | ParameterScalar[],
  metadata: ParameterMetadata = param.metadata ?? {},
) {
  if (metadata.readOnly || (param.valueSize ?? 0) > 224 || param.readError || param.value === null) {
    throw new Error(`${param.name} is read-only or its current value is unavailable.`);
  }
  return parseParameterDraft(param, metadata, parameterInputDraft(param, value));
}

export async function applyDeviceBatch(
  identity: DeviceIdentity, task: AutomationTaskContext, readPlan: () => DeviceBatch,
) {
  const plan = readPlan();
  requireDeviceHeartbeat(identity, plan.purpose !== 'tuning');
  if (!plan.writes.length) throw new Error('Select at least one writable parameter.');
  await task.checkAccess();
  const current = readPlan();
  if (JSON.stringify(current) !== JSON.stringify(plan)) {
    throw new Error('Parameter values or definitions changed before the write. Read the current values and try again.');
  }
  requireDeviceHeartbeat(identity, plan.purpose !== 'tuning');
  return observeBatch(identity, task, current);
}

async function observeBatch(identity: DeviceIdentity, task: AutomationTaskContext, plan: DeviceBatch) {
  const { sessionId, peerId, systemId, componentId, generation } = identity;
  const targetKey = parameterSourceKey(identity);
  const batchId = crypto.randomUUID();
  const started: ParameterBatchProgress = {
    sessionId, peerId, systemId, componentId, batchId, timestampMs: Date.now(), state: 'checking',
    items: plan.writes.map(({ parameterId, name, value }) => ({ parameterId, name, value, state: 'pending' })),
  };
  const state = requireIdleParameters(identity);
  task.setCancellable(false);
  state.applyParameterBatches([started]);
  const summarize = (batch: ParameterBatchProgress) => ({ ...batchPage(batch, 0, 20), rebootRequired: plan.rebootRequired ?? false });
  task.update(summarize(started));

  const progress = (state: SessionState) => state.parameterBatchesBySession[sessionId]?.[targetKey];
  try {
    await saveParameterBatch(sessionId, identity, batchId, plan.baseline,
      plan.writes.map(({ parameterId, value }) => ({ parameterId, value })), plan.metadataHash ?? undefined, plan.purpose, generation);
  } catch (error) {
    const state = useSessionStore.getState();
    if (progress(state) === started) state.applyParameterBatches([{ ...started, state: 'failed', timestampMs: Date.now(), message: String(error) }]);
  }

  const summaries = new WeakMap<ParameterBatchProgress, ReturnType<typeof summarize>>();
  const result = await trackDeviceOperation(task, (state) => {
    requireDevice(identity, state);
    const batch = progress(state);
    if (!batch || batch.batchId !== batchId) throw new Error('The parameter batch was replaced.');
    let summary = summaries.get(batch);
    if (!summary) {
      summary = summarize(batch);
      summaries.set(batch, summary);
    }
    return { progress: summary, active: parameterBatchActive(batch) };
  }, 30 * 60_000, async () => {
    const state = useSessionStore.getState();
    requireDevice(identity, state);
    const batch = progress(state);
    if (batch?.batchId === batchId && parameterBatchActive(batch)) {
      await cancelParameterBatch(sessionId, peerId, batchId, generation);
    }
  });
  if (result.state === 'cancelled') finishIncompleteTask('cancelled', result, result.message ?? undefined);
  if (result.state !== 'complete') {
    const changed = result.itemStates.saved || result.itemStates.verified || result.itemStates['storage-error'];
    const uncertain = result.itemStates.unconfirmed;
    finishIncompleteTask(changed ? 'partial' : uncertain ? 'unconfirmed' : 'failed', result, result.message ?? undefined);
  }
  return result;
}

function batchPage(batch: ParameterBatchProgress, offset: number, limit: number) {
  const { items, ...progress } = batch;
  const itemStates: Partial<Record<ParameterBatchProgress['items'][number]['state'], number>> = {};
  for (const { state } of items) itemStates[state] = (itemStates[state] ?? 0) + 1;
  return { ...progress, itemStates, ...pageOf(items, offset, limit) };
}

function batchForProfile(identity: DeviceIdentity, profile: ReturnType<typeof parseParameterProfile>, selectedNames: ReadonlySet<string>): DeviceBatch {
  const { params, metadataHash } = readProfileDevice(hammerDeviceContext(identity));
  const selected = profile.parameters.filter(param => selectedNames.has(param.name));
  if (selected.length !== selectedNames.size) throw new Error('A selected parameter is missing from the file.');
  const plan = planProfileRestore({ ...profile, parameters: selected }, params);
  if (plan.issues.length) throw new Error(plan.issues.join('\n'));
  if (plan.writes.length !== selected.length) throw new Error('Select writable parameters from the preview.');
  return { metadataHash, writes: plan.writes, rebootRequired: plan.rebootRequired,
    baseline: plan.writes.map(({ parameterId, current }) => ({ parameterId, value: current })) };
}

function sameBaseline(left: MavlinkParameterValue, right: MavlinkParameterValue) {
  return mavlinkParamKey(left) === mavlinkParamKey(right)
    && left.paramType === right.paramType && left.protocol === right.protocol
    && left.valueSize === right.valueSize && left.elementCount === right.elementCount
    && left.readError === right.readError
    && JSON.stringify(left.metadata ?? null) === JSON.stringify(right.metadata ?? null)
    && JSON.stringify(hammerParameterWireValue(left.value)) === JSON.stringify(hammerParameterWireValue(right.value));
}

async function standardWrite(identity: DeviceIdentity, task: AutomationTaskContext, param: MavlinkParameterValue, value: number) {
  const { sessionId, generation, peerId } = identity;
  const key = mavlinkParamKey(param);
  const requestId = crypto.randomUUID();
  const state = requireIdleParameters(identity);
  task.setCancellable(false);
  state.trackMavlinkParameterWrite(sessionId, key, { requestId, name: param.name, value, baselineTimestampMs: param.timestampMs, protocol: 'standard' });
  const status = { name: param.name, requestId, requestedValue: value };
  type StandardWriteStatus = typeof status & (
    { state: 'unconfirmed'; message: string; }
    | { state: 'accepted' | 'rejected'; currentValue: ParameterValue; }
  );
  task.update({ ...status, state: 'writing' });
  try {
    await setMavlinkParam(sessionId, { name: param.name, value, paramType: param.paramType,
      systemId: identity.systemId, componentId: identity.componentId, protocol: 'standard', requestId }, peerId, generation);
  } catch (error) {
    useSessionStore.setState(state => {
      const pending = { ...state.pendingMavlinkParamWritesBySession[sessionId] };
      if (pending[key]?.requestId !== requestId) return state;
      delete pending[key];
      return { pendingMavlinkParamWritesBySession: { ...state.pendingMavlinkParamWritesBySession, [sessionId]: pending } };
    });
    const result = { ...status, state: 'unconfirmed', message: String(error) };
    task.update(result);
    finishIncompleteTask('unconfirmed', result, result.message);
  }
  const result = await trackDeviceOperation<StandardWriteStatus>(task, state => {
    requireDevice(identity, state);
    const current = state.mavlinkParamsBySession[sessionId]?.[key];
    const pending = state.pendingMavlinkParamWritesBySession[sessionId]?.[key];
    if (pending?.requestId === requestId) return;
    if (pending) throw new Error('The parameter write was replaced.');
    if (!current || current.timestampMs <= param.timestampMs) {
      return { active: false, progress: { ...status, state: 'unconfirmed' as const,
        message: 'No PARAM_VALUE reply was received for the requested parameter.' } };
    }
    const accepted = current.paramType === param.paramType && typeof current.value === 'number'
      && (parameterType(param) === 'float32' ? current.value === Math.fround(value) : current.value === value);
    return { active: false, progress: { ...status, state: accepted ? 'accepted' as const : 'rejected' as const, currentValue: current.value } };
  }, 10_000);
  if (result.state === 'unconfirmed') finishIncompleteTask('unconfirmed', result, result.message);
  if (result.state === 'rejected') finishIncompleteTask('failed', result, 'The device replied with a different value.');
  return result;
}

async function writeDeviceParameter(identity: DeviceIdentity, task: AutomationTaskContext, name: string, input: ReturnType<typeof readParameterValue>) {
  const getParameter = () => {
    const state = requireIdleParameters(identity);
    const matches = deviceParameters(identity, state).filter(param => param.name === name);
    if (matches.length !== 1) throw new Error('Read the device and select a unique parameter name.');
    return matches[0];
  };
  const param = getParameter();
  if (param.protocol === 'hammer') {
    return applyDeviceBatch(identity, task, () => {
      const param = getParameter();
      const { metadataHash } = readProfileDevice(hammerDeviceContext(identity));
      if (param.protocol !== 'hammer' || param.parameterId === undefined) throw new Error('The Hammer parameter changed.');
      const value = hammerParameterWireValue(validatedParameterValue(param, input));
      const current = hammerParameterWireValue(param.value);
      return {
        baseline: [{ parameterId: param.parameterId, value: current }],
        writes: [{ name, parameterId: param.parameterId, current, value }],
        metadataHash,
        rebootRequired: Boolean(param.metadata?.rebootRequired),
      };
    });
  }

  const family = requireDevice(identity).family;
  const packs = family === 'px4' ? await loadPx4ParameterMetadataPacks() : undefined;
  const currentMetadata = () => {
    if (!packs) return param.metadata ?? {};
    const state = useSessionStore.getState();
    const version = Object.values(state.mavlinkAutopilotVersionsBySession[identity.sessionId] ?? {})
      .filter(version => parameterSourceKey(version) === parameterSourceKey(identity) && version.major > 0)
      .sort((left, right) => right.timestampMs - left.timestampMs)[0];
    const names = deviceParameters(identity, state).filter(param => param.protocol !== 'hammer').map(param => param.name);
    return { ...param.metadata, ...selectPx4ParameterMetadataPackAutomatically(names, version, packs).pack.params[name] };
  };
  const metadata = currentMetadata();
  const value = validatedParameterValue(param, input, metadata);
  if (typeof value !== 'number') throw new Error('Standard MAVLink can only write this device parameter as a number.');
  requireDeviceHeartbeat(identity, true);
  await task.checkAccess();
  const current = getParameter();
  if (family !== requireDevice(identity).family || !sameBaseline(param, current) || JSON.stringify(currentMetadata()) !== JSON.stringify(metadata)) {
    throw new Error('The parameter changed before the write. Read the current value and try again.');
  }
  requireDeviceHeartbeat(identity, true);
  return standardWrite(identity, task, current, value);
}

export const parameterTools: AutomationTool[] = [
  {
    name: 'device_parameters',
    description: 'Read cached MAVLink parameters for one live device. Includes parameter activity and paginated current values.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ ...pagingProperties, query: { type: 'string' } }),
    run(args) {
      const identity = deviceIdentity(args);
      const state = useSessionStore.getState();
      requireDevice(identity, state, 'parameters');
      const { limit, offset } = pageInputs(args);
      const query = typeof args.query === 'string' ? args.query.toLowerCase() : '';
      const params = deviceParameters(identity, state).filter(param => param.name.toLowerCase().includes(query));
      params.sort((a, b) => a.name.localeCompare(b.name));
      const key = parameterSourceKey(identity);
      const activity = state.parameterActivityBySession[identity.sessionId]?.[key];
      return { activity: activity ?? null, ...pageOf(params, offset, limit) };
    },
  },
  {
    name: 'device_parameter_batch',
    description: 'Page through the latest native parameter batch result for this exact device and batch ID.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ batchId: nameSchema, ...pagingProperties }, ['batchId']),
    run(args) {
      const identity = deviceIdentity(args);
      const state = useSessionStore.getState();
      requireDevice(identity, state);
      const batch = state.parameterBatchesBySession[identity.sessionId]?.[parameterSourceKey(identity)];
      if (!batch || batch.batchId !== args.batchId) throw new Error('The requested parameter batch is unavailable.');
      const { offset, limit } = pageInputs(args);
      return batchPage(batch, offset, limit);
    },
  },
  {
    name: 'device_parameter_refresh',
    description: 'Start or observe a MAVLink parameter refresh using the live device address and connection generation.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ protocol: { type: 'string', enum: ['auto', 'standard', 'hammer'], default: 'auto' } }),
    run(args, context) {
      const identity = deviceIdentity(args);
      requireDevice(identity);
      const protocol = args.protocol ?? 'auto';
      if (protocol !== 'auto' && protocol !== 'standard' && protocol !== 'hammer') throw new Error('Select a parameter protocol.');
      return context.startTask('Refresh device parameters', task => refreshDeviceParameters(identity, task, protocol));
    },
  },
  {
    name: 'device_parameter_refresh_stop',
    description: 'Stop a matching parameter read started by the app or MCP. Get requestId from the loading activity in device_parameters.',
    scope: 'device_read',
    effect: 'idempotent',
    inputSchema: deviceSchema({ requestId: { type: 'string', minLength: 1, maxLength: 128 } }, ['requestId']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const requestId = stringInput(args.requestId, 'requestId', 128);
      context.signal.throwIfAborted();
      await stopDeviceParameterRefresh(identity, requestId);
      return { requestId, cancellationRequested: true };
    },
  },
  {
    name: 'device_parameter_set',
    description: 'Set one typed device parameter. The task reports the standard MAVLink value reply or Hammer verified-save progress.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({ name: nameSchema, value: parameterValueSchema }, ['name', 'value']),
    run(args, context) {
      const identity = deviceIdentity(args);
      const name = stringInput(args.name, 'parameter name');
      const value = readParameterValue(args.value);
      return context.startTask('Set device parameter', task => writeDeviceParameter(identity, task, name, value));
    },
  },
  {
    name: 'device_parameter_import_preview',
    description: 'Compare a Hammer parameter profile file with the complete current device values and page through compatibility results.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema({ path: pathSchema, ...pagingProperties }, ['path']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const path = await context.resolvePath(stringInput(args.path, 'path', 4096), 'read');
      context.signal.throwIfAborted();
      const profile = parseParameterProfile(await readParameterProfileFile(path));
      context.signal.throwIfAborted();
      const { params, metadataHash } = readProfileDevice(hammerDeviceContext(identity));
      const plan = planProfileRestore(profile, params);
      const { offset, limit } = pageInputs(args);
      return { path, format: profile.format, fileMetadataHash: profile.metadataHash, metadataHash,
        writableCount: plan.writes.length, unchangedReadOnly: plan.unchangedReadOnly, rebootRequired: plan.rebootRequired,
        ...pageOf(plan.rows, offset, limit) };
    },
  },
  {
    name: 'device_parameter_import_apply',
    description: 'Write explicitly selected parameters from a Hammer profile file and verify the device readback.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({ path: pathSchema,
      names: { type: 'array', items: nameSchema, minItems: 1, maxItems: MAX_PROFILE_BATCH, uniqueItems: true } }, ['path', 'names']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const names = selectedNames(args.names);
      const path = await context.resolvePath(stringInput(args.path, 'path', 4096), 'read');
      context.signal.throwIfAborted();
      return context.startTask('Apply device parameter profile', async task => {
        const profile = parseParameterProfile(await readParameterProfileFile(path));
        task.signal.throwIfAborted();
        return applyDeviceBatch(identity, task, () => batchForProfile(identity, profile, names));
      });
    },
  },
  {
    name: 'device_parameter_export',
    description: 'Save the complete current Hammer parameter list or its differences from defaults as a JSON file to an absolute path.',
    scope: 'device_read',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({ path: pathSchema, mode: { type: 'string', enum: ['all', 'differences'], default: 'all' } }, ['path']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const mode = args.mode ?? 'all';
      if (mode !== 'all' && mode !== 'differences') throw new Error('Choose all parameters or differences from defaults.');
      const { profile } = captureParameterProfile(hammerDeviceContext(identity), mode);
      const destination = stringInput(args.path, 'path', 4096);
      return context.startTask('Export device parameters', task => writeAutomationOutput(context, task, destination, ['json'], async path => {
        requireDevice(identity);
        task.setCancellable(false);
        await writeParameterProfileFile(path, `${JSON.stringify(profile, null, 2)}\n`);
        return { path, count: profile.parameters.length, format: profile.format };
      }));
    },
  },
];

function selectedNames(value: AutomationArguments[string]) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PROFILE_BATCH) {
    throw new Error(`Select between 1 and ${MAX_PROFILE_BATCH} parameter names.`);
  }
  const names = new Set(value.map(name => stringInput(name, 'parameter name')));
  if (names.size !== value.length) throw new Error('Select each parameter only once.');
  return names;
}

async function refreshDeviceParameters(identity: DeviceIdentity, task: AutomationTaskContext, protocol: ParameterProtocolChoice) {
  const state = useSessionStore.getState();
  requireDevice(identity, state);
  const key = parameterSourceKey(identity);
  const prior = state.parameterActivityBySession[identity.sessionId]?.[key];
  const observe = prior?.state === 'loading';
  if (observe && protocol !== 'auto' && protocol !== prior.protocol) throw new Error('A different parameter protocol is already reading this device.');
  if (!observe) requireIdleParameters(identity);
  task.setCancellable(false);
  const submitted = observe ? Promise.resolve() : requestParameters(identity.sessionId, identity, protocol, 'refresh', identity.generation);
  const requestId = useSessionStore.getState().parameterActivityBySession[identity.sessionId]?.[key]?.requestId;
  await submitted;
  if (!requestId) throw new Error('The active parameter request ID is unavailable.');
  const activity = await trackDeviceOperation(task, state => {
    requireMavlinkConnection(identity, state);
    const activity = state.parameterActivityBySession[identity.sessionId]?.[key];
    if (activity?.requestId !== requestId) throw new Error('The selected parameter refresh changed.');
    return { progress: activity, active: activity.state === 'loading' };
  }, 10 * 60_000, () => stopDeviceParameterRefresh(identity, requestId));
  if (activity.state !== 'ready') finishIncompleteTask('failed', activity, activity.message ?? undefined);
  if (activity.message === 'Parameter download stopped' || activity.message?.startsWith('Stopped')) {
    finishIncompleteTask('cancelled', activity, activity.message);
  }
  return activity;
}

function stopDeviceParameterRefresh(identity: DeviceIdentity, requestId: string) {
  const state = useSessionStore.getState();
  requireMavlinkConnection(identity, state);
  const { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId } = identity;
  const activity = state.parameterActivityBySession[sessionId]?.[parameterSourceKey(identity)];
  if (activity?.state !== 'loading' || activity.requestId !== requestId) throw new Error('The selected parameter refresh is no longer active.');
  return cancelMavlinkParameterRefresh(sessionId, peerId, { systemId, componentId, peerConnectedAtMs, requestId }, generation);
}
