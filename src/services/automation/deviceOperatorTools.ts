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
import { hammerDeviceContext } from './deviceParameters';
import { trackDeviceOperation } from './deviceProgress';
import {
  deviceIdentity, deviceSchema, integerInput, livePeerIdentity, liveSessionIdentity, pageOf, peerTargetProperties,
  requireDevice, requireDeviceHeartbeat, requireLivePeer, requireLiveSession, requireMavlinkConnection,
  sessionTargetProperties, stringInput, toolSchema, type DeviceIdentity, type LivePeerIdentity, type LiveSessionIdentity,
} from './deviceTarget';
import { sameDeviceIdentity, useDeviceViewStore } from './deviceViews';
import { finishIncompleteTask, waitForDelay } from './jobs';
import type { AutomationTaskContext, AutomationTool } from './types';

const sessionFields = ['sessionId', 'generation'];
const maxOutputFrames = 100;
const frameLimit = { type: 'integer', minimum: 1, maximum: maxOutputFrames, default: 30 };
const terminalTextSchema = { type: 'string', minLength: 1, maxLength: 4096 };
// The native duration is an unsigned 32-bit millisecond count.
const MAX_ACTUATOR_TEST_DURATION_MS = 0xffffffff;
const ACTUATOR_VERIFY_INTERVAL_MS = 1000;
const textEncoder = new TextEncoder();
const terminalKeys = { interrupt: 0x03, escape: 0x1b, tab: 0x09, enter: 0x0d } as const;
const consolePayloadProperties = {
  mode: { type: 'string', enum: ['text', 'hex'] },
  payload: { type: 'string', maxLength: 8192 },
  ending: { type: 'string', enum: ['none', 'lf', 'crlf'], default: 'none' },
  intervalMs: { type: 'integer', minimum: 1, maximum: 100000, default: 100 },
};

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

function rawMode(input: unknown): 'text' | 'hex' {
  if (input !== 'text' && input !== 'hex') throw new Error('Select text or hex.');
  return input;
}

function lineEnding(input: unknown): 'none' | 'lf' | 'crlf' {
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
  // A repeat without a count runs until it is stopped, which is its normal end.
  if (result.status === 'stopped' && count !== 0) finishIncompleteTask('cancelled', result);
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
  if (Object.values(useDeviceViewStore.getState().actuatorViews).some(view => view.sending)) {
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

interface RunningActuatorTest {
  clientId: string;
  identity: DeviceIdentity;
  values: ActuatorTestValues;
  deadline: number;
}

/** MCP actuator tests by task ID; the native worker resends their targets until the deadline. */
const actuatorTests = new Map<string, RunningActuatorTest>();

function actuatorCommand(identity: DeviceIdentity, testId: string, action: 'start' | 'update' | 'verify' | 'stop', payload = {}) {
  const { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId } = identity;
  requireMavlinkConnection(identity);
  return sendSessionProtocolCommand({ sessionId, generation, peerId, commandId: `mavlink.actuator-test.${action}`,
    payload: { systemId, componentId, peerConnectedAtMs, testId, ...payload } });
}

async function runActuatorTest(
  identity: DeviceIdentity, task: AutomationTaskContext, values: ActuatorTestValues, durationMs: number, clientId: string,
) {
  const startedAt = Date.now();
  const test: RunningActuatorTest = { clientId, identity, values, deadline: startedAt + durationMs };
  const summary = () => ({ durationMs: Date.now() - startedAt });
  task.signal.throwIfAborted();
  actuatorTests.set(task.taskId, test);
  try {
    await actuatorCommand(identity, task.taskId, 'start', { ...values, durationMs });
    task.update({ state: 'sending', durationMs });
    // The native worker stops on its own deadline or a missing acknowledgement; verify detects either.
    while (Date.now() < test.deadline) {
      await waitForDelay(Math.min(test.deadline - Date.now(), ACTUATOR_VERIFY_INTERVAL_MS), task.signal);
      if (Date.now() - startedAt > 1_100) await actuatorCommand(identity, task.taskId, 'verify');
    }
    task.signal.throwIfAborted();
    await actuatorCommand(identity, task.taskId, 'verify');
    task.signal.throwIfAborted();
    return { state: 'acknowledged', durationMs: test.deadline - startedAt };
  } catch (error) {
    try {
      await actuatorCommand(identity, task.taskId, 'stop');
    } catch (stopError) {
      finishIncompleteTask('unconfirmed', { state: 'stop_unconfirmed', ...summary() }, String(stopError));
    }
    task.signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('acknowledgement') || message.includes('result is unavailable')) {
      finishIncompleteTask('unconfirmed', { state: 'unconfirmed', ...summary() }, message);
    }
    throw error;
  } finally {
    actuatorTests.delete(task.taskId);
  }
}

export const operatorTools: AutomationTool[] = [
  {
    name: 'device_terminal_send',
    description: 'Send UTF-8 text or one Terminal control key to a connected target. Specify exactly one of text or key. Text can include line endings. Returns the bytes written.',
    scope: 'device_maintenance',
    effect: 'destructive',
    inputSchema: toolSchema({ ...sessionTargetProperties, ...peerTargetProperties, text: terminalTextSchema, key: { type: 'string', enum: Object.keys(terminalKeys) } }, sessionFields),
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
    effect: 'read',
    inputSchema: toolSchema({ ...sessionTargetProperties, peerId: { type: 'string', minLength: 1 }, limit: frameLimit }, sessionFields),
    run(args) {
      const identity = liveSessionIdentity(args);
      terminalSession(identity);
      const peerId = args.peerId === undefined ? undefined : stringInput(args.peerId, 'peerId');
      return terminalFrames(identity, peerId, integerInput(args.limit ?? 30, 'limit', 1, maxOutputFrames));
    },
  },
  {
    name: 'device_raw_transmission_send',
    description: 'Write Text or Hex to an explicit Raw or Line CSV Console target. repeatCount above 1 repeats through the native scheduler; 0 repeats until device_raw_transmission_stop or task_cancel. task_status reports the confirmed count.',
    scope: 'device_maintenance',
    effect: 'destructive',
    inputSchema: toolSchema({ ...sessionTargetProperties, ...peerTargetProperties, ...consolePayloadProperties,
      repeatCount: { type: 'integer', minimum: 0, maximum: 100000, default: 1 } }, [...sessionFields, 'mode', 'payload']),
    async run(args, context) {
      const identity = livePeerIdentity(args);
      requireRawConsoleTarget(identity);
      if (typeof args.payload !== 'string') throw new Error('Provide a text or hex payload.');
      const bytes = consolePayloadBytes(rawMode(args.mode), args.payload, lineEnding(args.ending ?? 'none'));
      if (!bytes.length) throw new Error('Provide bytes or a line ending to send.');
      const count = integerInput(args.repeatCount ?? 1, 'repeatCount', 0, 100000);
      const intervalMs = integerInput(args.intervalMs ?? 100, 'intervalMs', 1, 100000);
      if (count !== 1) return context.startTask('Repeat Console transmission', task => runConsoleRepeat(identity, task, bytes, count, intervalMs));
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
    effect: 'idempotent',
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
    name: 'device_raw_transmission_status',
    description: 'Read the running Console repeat transmission, including its runId and confirmed count.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: toolSchema(sessionTargetProperties, sessionFields),
    run(args) {
      const identity = liveSessionIdentity(args);
      requireConsoleSession(identity);
      return { repeat: useSessionStore.getState().repeatSendBySession[identity.sessionId] ?? null };
    },
  },
  {
    name: 'device_actuator_test_start',
    description: 'Drive Hammer motors and servos on a disarmed device for durationMs, resending targets at 20 Hz like the Actuator panel. Select outputs by 1-based index. Change targets or extend the test with device_actuator_test_update and stop it with task_cancel. The task fails as soon as the flight controller stops acknowledging.',
    scope: 'device_maintenance',
    effect: 'destructive',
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
        return runActuatorTest(identity, task, liveActuatorValues(identity, plan), durationMs, context.clientId);
      });
    },
  },
  {
    name: 'device_actuator_test_update',
    description: 'Change your running actuator test. Motors and servos form the complete new target set: outputs you omit stop. Omit both to keep the current targets. durationMs restarts the remaining time from now.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({
      taskId: { type: 'string', minLength: 1, maxLength: 128 },
      motors: actuatorTargetSchema('percent', { type: 'number', minimum: 0, maximum: 100 }),
      servos: actuatorTargetSchema('angleDegrees', { type: 'number' }),
      durationMs: { type: 'integer', minimum: 1, maximum: MAX_ACTUATOR_TEST_DURATION_MS },
    }, ['taskId']),
    async run(args, context) {
      const identity = deviceIdentity(args);
      const taskId = stringInput(args.taskId, 'taskId', 128);
      const test = actuatorTests.get(taskId);
      if (!test || test.clientId !== context.clientId || !sameDeviceIdentity(test.identity, identity)) {
        throw new Error('None of your running actuator tests on this device has this taskId.');
      }
      const durationMs = args.durationMs === undefined ? undefined : integerInput(args.durationMs, 'durationMs', 1, MAX_ACTUATOR_TEST_DURATION_MS);
      let values = test.values;
      if (args.motors !== undefined || args.servos !== undefined) {
        requireDeviceHeartbeat(identity, true);
        values = liveActuatorValues(identity, actuatorTestPlan(identity, args.motors, args.servos));
      }
      context.signal.throwIfAborted();
      await actuatorCommand(identity, taskId, 'update', { ...values, ...(durationMs === undefined ? {} : { durationMs }) });
      test.values = values;
      if (durationMs !== undefined) test.deadline = Date.now() + durationMs;
      return { taskId, remainingMs: Math.max(0, test.deadline - Date.now()) };
    },
  },
  {
    name: 'device_actuator_test_status',
    description: 'Read the Hammer actuator tests on this device: tests you started through MCP and the Actuator panel test view.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema(),
    run(args, context) {
      const identity = deviceIdentity(args);
      requireDevice(identity, undefined, 'actuator');
      const now = Date.now();
      const tests = [...actuatorTests].filter(([, test]) => test.clientId === context.clientId && sameDeviceIdentity(test.identity, identity))
        .map(([taskId, test]) => ({ taskId, remainingMs: Math.max(0, test.deadline - now), ...test.values }));
      const view = useDeviceViewStore.getState().actuatorViews[identity.sessionId];
      if (!view || !sameDeviceIdentity(view.identity, identity)) return { tests, panel: { visible: false, sending: false } };
      return { tests, panel: { visible: true, sending: view.sending, blocked: view.blocked || null, error: view.error || null,
        source: parameterSourceKey(view.identity) } };
    },
  },
];
