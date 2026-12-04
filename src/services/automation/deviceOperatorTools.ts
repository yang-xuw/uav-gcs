import { parameterSourceKey } from '../../models/parameters';
import type { ActuatorTestValues } from '../../models/mavlink/hammer/actuatorTest';
import type { RawFrameEvent } from '../../models/session';
import { useSessionStore } from '../../store/useSessionStore';
import { consolePayloadBytes, nextRepeatRunId } from '../consoleTransmission';
import { sendSessionProtocolCommand } from '../SessionBridge';
import { actuatorConfiguration, actuatorSnapshot } from '../mavlink/hammer/actuators/configuration';
import { servoLogicalRange } from '../mavlink/hammer/actuators/kinematics';
import { actuatorTestValues } from '../mavlink/hammer/actuators/testing';
import { validateActuators } from '../mavlink/hammer/actuators/validation';
import { readProfileDevice } from '../mavlink/hammer/parameters/profileActions';
import {
  sameDeviceIdentity, sessionDraft, stageSessionDraft, useDeviceHandoffStore, type ActuatorDraft, type RawDraft,
} from './deviceHandoffs';
import { hammerDeviceContext } from './deviceParameters';
import { trackDeviceOperation } from './deviceProgress';
import {
  deviceIdentity, deviceSchema, integerInput, livePeerIdentity, liveSessionIdentity, pageOf, peerTargetProperties,
  requireDevice, requireDeviceHeartbeat, requireLivePeer, requireLiveSession, requireMavlinkConnection,
  sessionTargetProperties, stringInput, toolSchema, type DeviceIdentity, type LivePeerIdentity, type LiveSessionIdentity,
} from './deviceTarget';
import { finishIncompleteTask, waitForDelay } from './jobs';
import type { AutomationContext, AutomationTaskContext, AutomationTool } from './types';

const sessionFields = ['sessionId', 'generation'];
const maxOutputFrames = 100;
const frameLimit = { type: 'integer', minimum: 1, maximum: maxOutputFrames, default: 30 };
const stagedText = { type: 'string', minLength: 1, maxLength: 4096 };
const MAX_ACTUATOR_TEST_DURATION_MS = 3000;
const textEncoder = new TextEncoder();
const terminalKeys = { interrupt: 0x03, escape: 0x1b, tab: 0x09, enter: 0x0d } as const;
const consolePayloadProperties = {
  mode: { type: 'string', enum: ['text', 'hex'] },
  payload: { type: 'string', maxLength: 8192 },
  ending: { type: 'string', enum: ['none', 'lf', 'crlf'], default: 'none' },
  intervalMs: { type: 'integer', minimum: 1, maximum: 100000, default: 100 },
};

function draftOwner(context: AutomationContext) {
  context.signal.throwIfAborted();
  return { id: crypto.randomUUID(), clientId: context.clientId, clientName: context.clientName };
}

function chooseSessionPanel(
  identity: LiveSessionIdentity, context: AutomationContext, panel: 'terminal' | 'io' | 'mavlink-shell' | 'mavlink-actuator',
  target?: DeviceIdentity,
) {
  const state = useSessionStore.getState();
  if (target) state.setSelectedPeer(identity.sessionId, target.peerId ?? null);
  if (panel === 'terminal' || panel === 'io') state.setSessionActivePanel(identity.sessionId, panel);
  else state.openSessionDynamicPanel(identity.sessionId, panel);
  context.selectSection('live');
  state.setActiveSession(identity.sessionId);
}

function terminalText(input: unknown) {
  if (typeof input !== 'string' || !input.length || input.length > 4096) {
    throw new Error('Supply 1 to 4096 characters of Terminal text.');
  }
  const text = input;
  if (Array.from(text).some(char => {
    const code = char.charCodeAt(0);
    return code < 32 && !['\t', '\r', '\n'].includes(char) || code === 127;
  })) throw new Error('Terminal text accepts printable characters, tabs, and line endings.');
  return text;
}

function terminalSession(identity: LiveSessionIdentity) {
  const config = requireLiveSession(identity);
  if (config.parser.id !== 'terminal') throw new Error('Select a live Terminal session.');
  return config;
}

function requireConsoleSession(identity: LiveSessionIdentity) {
  if (requireLiveSession(identity).parser.id === 'terminal') throw new Error('Select a live Console session.');
}

function terminalFrames(identity: LiveSessionIdentity, peerId: string | undefined, limit: number) {
  const state = useSessionStore.getState();
  if (peerId && !state.peersBySession[identity.sessionId]?.some(peer => peer.peerId === peerId && peer.connected)) {
    throw new Error('The selected peer is disconnected.');
  }
  const buffer = state.rawFramesBySession[identity.sessionId];
  const frames: RawFrameEvent[] = [];
  for (let block = (buffer?.blocks.length ?? 0) - 1; block >= 0 && frames.length < limit; block--) {
    const entries = buffer.blocks[block];
    for (let index = entries.length - 1; index >= 0 && frames.length < limit; index--) {
      const entry = entries[index];
      if (entry.direction === 'rx' && (!peerId || entry.peerId === peerId)) frames.push(entry);
    }
  }
  const page = pageOf(frames, 0, limit);
  return { frames: page.items.reverse(), responseLimited: page.nextOffset !== null };
}

function rawMode(input: unknown): RawDraft['mode'] {
  if (input !== 'text' && input !== 'hex') throw new Error('Select text or hex.');
  return input;
}

function lineEnding(input: unknown): RawDraft['ending'] {
  if (input !== 'none' && input !== 'lf' && input !== 'crlf') throw new Error('Select none, lf, or crlf.');
  return input;
}

function requireRawConsoleTarget(identity: LivePeerIdentity) {
  const { parser } = requireLivePeer(identity);
  if (parser.id !== 'raw' && parser.id !== 'line-csv') throw new Error('Select a live Raw or Line CSV Console session.');
  if (useSessionStore.getState().repeatSendBySession[identity.sessionId]) throw new Error('A repeat transmission is already running.');
}

function stopRepeatTransmission({ sessionId, generation }: LiveSessionIdentity, runId: number) {
  return sendSessionProtocolCommand({ sessionId, generation, commandId: 'console.repeat.stop', payload: { runId } });
}

async function runConsoleRepeat(
  identity: LivePeerIdentity, task: AutomationTaskContext, bytes: number[], count: number, intervalMs: number,
) {
  await task.checkAccess();
  requireRawConsoleTarget(identity);
  const { sessionId, generation, peerId, peerConnectedAtMs } = identity;
  const runId = nextRepeatRunId();
  task.setCancellable(false);
  await sendSessionProtocolCommand({ sessionId, generation, peerId, commandId: 'console.repeat.start',
    payload: { bytes, peerConnectedAtMs, count, intervalMs, runId } });
  const currentRun = () => useSessionStore.getState().repeatSendBySession[sessionId]?.runId === runId;
  const result = await trackDeviceOperation(task, state => {
    requireLiveSession(identity, state);
    const active = state.repeatSendBySession[sessionId];
    if (active?.runId === runId) return { progress: active, active: true };
    const last = state.repeatSendResultBySession[sessionId];
    if (last?.runId === runId) return { progress: last, active: false };
  }, intervalMs + 10_000, () => stopRepeatTransmission(identity, runId)).catch(async error => {
    if (currentRun()) await stopRepeatTransmission(identity, runId).catch(() => {});
    throw error;
  });
  if (result.status === 'stopped') finishIncompleteTask('cancelled', result);
  if (result.status === 'error') finishIncompleteTask(result.sentCount > 0 ? 'partial' : 'failed', result, result.message);
  return result;
}

function readActuatorTargets(
  items: unknown, field: 'percent' | 'angleDegrees', validate: (index: number, value: number) => number,
) {
  if (items === undefined) return {};
  if (!Array.isArray(items) || items.length > 16) throw new Error('Provide up to 16 actuator targets.');
  const targets: Record<number, number> = {};
  for (const item of items) {
    if (!item || typeof item !== 'object' || !('index' in item) || !(field in item)) throw new Error('Provide an actuator index and value.');
    const index = integerInput(item.index, 'actuator index', 1, 16) - 1;
    const value = item[field as keyof typeof item];
    if (typeof value !== 'number' || !Number.isFinite(value) || Object.hasOwn(targets, index)) {
      throw new Error('Select each actuator once and provide finite target values.');
    }
    targets[index] = validate(index, value);
  }
  return targets;
}

function actuatorTargetSchema(field: string, value: Record<string, unknown>) {
  return { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: false,
    properties: { index: { type: 'integer', minimum: 1, maximum: 16 }, [field]: value }, required: ['index', field] } };
}

function actuatorTestPlan(identity: DeviceIdentity, motorValues: unknown, servoValues: unknown) {
  requireDevice(identity, undefined, 'actuator');
  if (Object.values(useDeviceHandoffStore.getState().actuatorViews).some(view => view.sending)) {
    throw new Error('Stop the current actuator test first.');
  }
  const { params } = readProfileDevice(hammerDeviceContext(identity));
  const snapshot = actuatorSnapshot(params);
  if (snapshot.missing.length) throw new Error('Read complete actuator configuration first.');
  const config = actuatorConfiguration(snapshot.values);
  const motors = readActuatorTargets(motorValues, 'percent', (index, percent) => {
    if (!config.motors.some(motor => motor.index === index) || percent < 0 || percent > 100) {
      throw new Error(`Motor ${index + 1} is disabled or the requested percentage is out of range.`);
    }
    return percent / 100;
  });
  const servos = readActuatorTargets(servoValues, 'angleDegrees', (index, angle) => {
    const servo = config.servos.find(servo => servo.index === index);
    if (!servo) throw new Error(`Servo ${index + 1} is disabled.`);
    const { min, max } = servoLogicalRange(servo);
    if (angle < min || angle > max) throw new Error(`Servo ${index + 1} target must be between ${min} and ${max} degrees.`);
    return angle;
  });
  return { params, snapshot, config, motors, servos };
}

function prepareActuators(identity: DeviceIdentity, motorValues: unknown, servoValues: unknown, context: AutomationContext) {
  const { snapshot, config, motors, servos } = actuatorTestPlan(identity, motorValues, servoValues);
  const draft: ActuatorDraft = {
    ...draftOwner(context), kind: 'actuator', identity, motors, servos,
    configurationSignature: `${snapshot.signature}\n${JSON.stringify(snapshot.values)}`,
  };
  stageSessionDraft(draft);
  chooseSessionPanel(identity, context, 'mavlink-actuator', identity);
  return { draftId: draft.id, state: 'awaiting_operator', motorCount: config.motors.length, servoCount: config.servos.length };
}

function liveActuatorValues(identity: DeviceIdentity, plan: ReturnType<typeof actuatorTestPlan>) {
  const { sessionId, generation } = identity;
  const key = parameterSourceKey(identity);
  const state = useSessionStore.getState();
  const draft = state.configurationBySession[sessionId]?.targets[key];
  if (draft?.generation === generation && Object.keys(draft.edits).length) throw new Error('Save or discard actuator configuration changes before testing.');
  const definitions = state.parameterDefinitionsBySession[sessionId]?.[key];
  const report = definitions?.actuatorCapabilities;
  const { config, motors, servos, snapshot, params } = plan;
  const issues = validateActuators(snapshot.values, {}, report?.state === 'ready' ? report.value ?? undefined : undefined, params);
  if (issues.length) throw new Error(issues[0].message);
  const selectedMotors = config.motors.filter(motor => Object.hasOwn(motors, motor.index));
  const selectedServos = config.servos.filter(servo => Object.hasOwn(servos, servo.index));
  if (!selectedMotors.length && !selectedServos.length) throw new Error('Select at least one actuator to test.');
  return actuatorTestValues({ ...config, motors: selectedMotors, servos: selectedServos }, motors, servos);
}

async function runActuatorTest(identity: DeviceIdentity, task: AutomationTaskContext, values: ActuatorTestValues, durationMs: number) {
  const { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId } = identity;
  const command = (action: 'start' | 'verify' | 'stop') => {
    requireMavlinkConnection(identity);
    return sendSessionProtocolCommand({ sessionId, generation, peerId, commandId: `mavlink.actuator-test.${action}`,
      payload: { systemId, componentId, peerConnectedAtMs, testId: task.taskId,
        ...(action === 'start' ? { ...values, durationMs } : {}) } });
  };
  task.signal.throwIfAborted();
  try {
    await command('start');
    task.update({ state: 'sent', durationMs });
    await waitForDelay(durationMs, task.signal);
    task.signal.throwIfAborted();
    await command('verify');
    task.signal.throwIfAborted();
    return { state: 'acknowledged', durationMs };
  } catch (error) {
    try {
      await command('stop');
    } catch (stopError) {
      finishIncompleteTask('unconfirmed', { state: 'stop_unconfirmed', durationMs }, String(stopError));
    }
    task.signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('acknowledgement') || message.includes('result is unavailable')) {
      finishIncompleteTask('unconfirmed', { state: 'unconfirmed', durationMs }, message);
    }
    throw error;
  }
}

export const operatorTools: AutomationTool[] = [
  {
    name: 'device_terminal_send',
    description: 'Send UTF-8 text or one Terminal control key to a connected target. Specify exactly one of text or key. Text can include line endings. Returns the bytes written.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ ...sessionTargetProperties, ...peerTargetProperties, text: stagedText, key: { type: 'string', enum: Object.keys(terminalKeys) } }, sessionFields),
    async run(args, context) {
      const identity = livePeerIdentity(args);
      if (requireLivePeer(identity).parser.id !== 'terminal') throw new Error('Select a live Terminal session.');
      const { sessionId, generation, peerId, peerConnectedAtMs } = identity;
      if ((args.text === undefined) === (args.key === undefined)) throw new Error('Specify either text or one Terminal control key.');
      let bytes: number[];
      if (args.key === undefined) bytes = Array.from(textEncoder.encode(terminalText(args.text)));
      else {
        const key = Object.entries(terminalKeys).find(([name]) => name === args.key);
        if (!key) throw new Error('Select a supported Terminal control key.');
        bytes = [key[1]];
      }
      context.signal.throwIfAborted();
      await sendSessionProtocolCommand({ sessionId, generation, peerId, commandId: 'terminal.write', payload: { bytes, peerConnectedAtMs } });
      return { bytesWritten: bytes.length };
    },
  },
  {
    name: 'device_terminal_read',
    description: 'Read recent cached RX frames from a live Terminal session, optionally filtered to a connected peer.',
    scope: 'device_read',
    inputSchema: toolSchema({ ...sessionTargetProperties, peerId: { type: 'string', minLength: 1 }, limit: frameLimit }, sessionFields),
    run(args) {
      const identity = liveSessionIdentity(args);
      terminalSession(identity);
      const peerId = args.peerId === undefined ? undefined : stringInput(args.peerId, 'peerId');
      return terminalFrames(identity, peerId, integerInput(args.limit ?? 30, 'limit', 1, maxOutputFrames));
    },
  },
  {
    name: 'device_terminal_prepare',
    description: 'Show a text draft in the live Terminal for a local operator to review and send. Preparing text does not transmit bytes.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ ...sessionTargetProperties, text: stagedText }, [...sessionFields, 'text']),
    run(args, context) {
      const identity = liveSessionIdentity(args);
      terminalSession(identity);
      const draft = { ...draftOwner(context), kind: 'terminal' as const, identity, text: terminalText(args.text) };
      stageSessionDraft(draft);
      chooseSessionPanel(identity, context, 'terminal');
      return { draftId: draft.id, state: 'awaiting_operator' };
    },
  },
  {
    name: 'device_raw_transmission_send',
    description: 'Write Text or Hex to an explicit Raw or Line CSV Console target. Finite repeats use the native scheduler and report the confirmed count through task_status.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ ...sessionTargetProperties, ...peerTargetProperties, ...consolePayloadProperties,
      repeatCount: { type: 'integer', minimum: 1, maximum: 100000, default: 1 } }, [...sessionFields, 'mode', 'payload']),
    async run(args, context) {
      const identity = livePeerIdentity(args);
      requireRawConsoleTarget(identity);
      if (typeof args.payload !== 'string') throw new Error('Provide a text or hex payload.');
      const bytes = consolePayloadBytes(rawMode(args.mode), args.payload, lineEnding(args.ending ?? 'none'));
      if (!bytes.length) throw new Error('Provide bytes or a line ending to send.');
      const count = integerInput(args.repeatCount ?? 1, 'repeatCount', 1, 100000);
      const intervalMs = integerInput(args.intervalMs ?? 100, 'intervalMs', 1, 100000);
      if (count > 1) return context.startTask('Repeat Console transmission', task => runConsoleRepeat(identity, task, bytes, count, intervalMs));
      const { sessionId, generation, peerId, peerConnectedAtMs } = identity;
      context.signal.throwIfAborted();
      await sendSessionProtocolCommand({ sessionId, generation, peerId, commandId: 'console.write', payload: { bytes, peerConnectedAtMs } });
      return { sentCount: 1, bytesWritten: bytes.length };
    },
  },
  {
    name: 'device_raw_transmission_stop',
    description: 'Stop a running Console repeat by its current session generation and runId from device_raw_transmission_status.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ ...sessionTargetProperties, runId: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } }, [...sessionFields, 'runId']),
    async run(args, context) {
      const identity = liveSessionIdentity(args);
      requireConsoleSession(identity);
      const runId = integerInput(args.runId, 'runId', 1);
      if (useSessionStore.getState().repeatSendBySession[identity.sessionId]?.runId !== runId) {
        throw new Error('The selected repeat transmission is no longer running.');
      }
      context.signal.throwIfAborted();
      await stopRepeatTransmission(identity, runId);
      return { runId, stopped: true };
    },
  },
  {
    name: 'device_raw_transmission_prepare',
    description: 'Stage a text or hex payload and optional repeat settings for review in Console. The operator loads the draft and starts sending locally.',
    scope: 'device_maintenance',
    inputSchema: toolSchema({ ...sessionTargetProperties, mode: { type: 'string', enum: ['text', 'hex'] },
      payload: { type: 'string', maxLength: 8192 }, ending: { type: 'string', enum: ['none', 'lf', 'crlf'], default: 'none' },
      repeatCount: { type: 'integer', minimum: 0, maximum: 100000, default: 1 },
      intervalMs: { type: 'integer', minimum: 1, maximum: 100000, default: 100 } }, [...sessionFields, 'mode', 'payload']),
    run(args, context) {
      const identity = liveSessionIdentity(args);
      requireConsoleSession(identity);
      const mode = rawMode(args.mode);
      const ending = lineEnding(args.ending ?? 'none');
      if (typeof args.payload !== 'string' || args.payload.length > 8192) throw new Error('Supply a payload of up to 8192 characters.');
      if (mode === 'hex' && !/^(?:[a-fA-F0-9]{2})*$/.test(args.payload.replace(/\s/g, ''))) {
        throw new Error('Supply complete hexadecimal byte pairs.');
      }
      if ((mode === 'hex' ? !args.payload.trim() : !args.payload) && ending === 'none') throw new Error('Provide a payload or line ending.');
      const draft: RawDraft = {
        ...draftOwner(context), kind: 'raw', identity, mode, ending, payload: args.payload,
        repeatCount: integerInput(args.repeatCount ?? 1, 'repeatCount', 0, 100000),
        intervalMs: integerInput(args.intervalMs ?? 100, 'intervalMs', 1, 100000),
      };
      stageSessionDraft(draft);
      chooseSessionPanel(identity, context, 'io');
      return { draftId: draft.id, state: 'awaiting_operator', repeat: useSessionStore.getState().repeatSendBySession[identity.sessionId] ?? null };
    },
  },
  {
    name: 'device_raw_transmission_status',
    description: 'Read current local repeat transmission progress and whether this client has a queued Console draft.',
    scope: 'device_read',
    inputSchema: toolSchema(sessionTargetProperties, sessionFields),
    run(args, context) {
      const identity = liveSessionIdentity(args);
      requireConsoleSession(identity);
      const draft = sessionDraft(useDeviceHandoffStore.getState(), 'raw', identity.sessionId, identity.generation);
      return { repeat: useSessionStore.getState().repeatSendBySession[identity.sessionId] ?? null,
        pendingDraft: draft?.clientId === context.clientId };
    },
  },
  {
    name: 'device_px4_shell_prepare',
    description: 'Show the PX4 Shell for an explicit device with an optional text draft. Opening a new shell and sending staged text require local operator action.',
    scope: 'device_maintenance',
    inputSchema: deviceSchema({ text: stagedText }),
    run(args, context) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'shell');
      const draft = { ...draftOwner(context), kind: 'shell' as const, identity, text: args.text === undefined ? null : terminalText(args.text) };
      stageSessionDraft(draft);
      chooseSessionPanel(identity, context, 'mavlink-shell', identity);
      return { draftId: draft.id, state: 'awaiting_operator' };
    },
  },
  {
    name: 'device_px4_shell_output',
    description: 'Read recent cached bytes and status of the PX4 Shell opened locally for the exact device.',
    scope: 'device_read',
    inputSchema: deviceSchema({ limit: frameLimit }),
    run(args) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'shell');
      const view = useDeviceHandoffStore.getState().shellViews[identity.sessionId];
      if (!view || !sameDeviceIdentity(view.identity, identity)) return { opened: false, error: null, chunks: [], text: '' };
      const limit = integerInput(args.limit ?? 30, 'limit', 1, maxOutputFrames);
      const chunks = (useSessionStore.getState().mavlinkShellOutputBySession[identity.sessionId] ?? [])
        .filter(chunk => chunk.shellId === view.shellId).slice(-limit);
      const text = new TextDecoder().decode(Uint8Array.from(chunks.flatMap(chunk => chunk.data)));
      return { opened: view.opened, error: view.error, chunks, text };
    },
  },
  {
    name: 'device_actuator_test_start',
    description: 'Run a single time-limited Hammer actuator test on a disarmed device. Select outputs by 1-based index. Poll the task for the flight controller acknowledgement.',
    scope: 'device_maintenance',
    inputSchema: deviceSchema({
      motors: actuatorTargetSchema('percent', { type: 'number', minimum: 0, maximum: 100 }),
      servos: actuatorTargetSchema('angleDegrees', { type: 'number' }),
      durationMs: { type: 'integer', minimum: 1, maximum: MAX_ACTUATOR_TEST_DURATION_MS },
    }, ['durationMs']),
    run(args, context) {
      const identity = deviceIdentity(args);
      const durationMs = integerInput(args.durationMs, 'durationMs', 1, MAX_ACTUATOR_TEST_DURATION_MS);
      return context.startTask('Test Hammer actuators', async task => {
        await task.checkAccess();
        requireDeviceHeartbeat(identity, true);
        const plan = actuatorTestPlan(identity, args.motors, args.servos);
        return runActuatorTest(identity, task, liveActuatorValues(identity, plan), durationMs);
      });
    },
  },
  {
    name: 'device_actuator_test_prepare',
    description: 'Stage local Hammer actuator preview values using 1-based actuator indexes. Loading the preview and sending test values are local operator actions.',
    scope: 'device_maintenance',
    inputSchema: deviceSchema({
      motors: actuatorTargetSchema('percent', { type: 'number', minimum: 0, maximum: 100 }),
      servos: actuatorTargetSchema('angleDegrees', { type: 'number' }),
    }),
    run(args, context) {
      return prepareActuators(deviceIdentity(args), args.motors, args.servos, context);
    },
  },
  {
    name: 'device_actuator_test_status',
    description: 'Read the state of the live Hammer Actuator test view, including local sending and any block or error.',
    scope: 'device_read',
    inputSchema: deviceSchema(),
    run(args) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'actuator');
      const store = useDeviceHandoffStore.getState();
      const view = store.actuatorViews[identity.sessionId];
      const staged = store.sessionDrafts[`actuator:${identity.sessionId}`];
      const pendingPreview = staged?.kind === 'actuator' && sameDeviceIdentity(staged.identity, identity);
      if (!view || !sameDeviceIdentity(view.identity, identity)) return { visible: false, sending: false, pendingPreview };
      return { visible: true, sending: view.sending, blocked: view.blocked || null, error: view.error || null,
        pendingPreview, source: parameterSourceKey(view.identity) };
    },
  },
];
