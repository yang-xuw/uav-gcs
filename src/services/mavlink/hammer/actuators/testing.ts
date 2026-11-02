import type { ActuatorConfiguration } from '../../../../models/mavlink/hammer/actuators';
import type { ActuatorTestTarget, ActuatorTestValues } from '../../../../models/mavlink/hammer/actuatorTest';
import { useSessionStore } from '../../../../store/useSessionStore';
import { sendSessionProtocolCommand } from '../../../SessionBridge';
import { clampServoTarget } from './kinematics';

export function actuatorTestValues(config: ActuatorConfiguration, motors: Record<number, number>, servos: Record<number, number>): ActuatorTestValues {
  const values: ActuatorTestValues = { motorValue: Array(16).fill(0), servoAngle: Array(16).fill(0), motorMask: 0, servoMask: 0 };
  for (const motor of config.motors) {
    if (!motor.port) continue;
    values.motorMask |= 1 << motor.index;
    values.motorValue[motor.index] = motors[motor.index] ?? 0;
  }
  for (const servo of config.servos) {
    if (!servo.port) continue;
    values.servoMask |= 1 << servo.index;
    values.servoAngle[servo.index] = clampServoTarget(servo, servos[servo.index] ?? 0) * Math.PI / 180;
  }
  return values;
}

const queues = new Map<string, Promise<void>>();
function enqueue(sessionId: string, operation: () => Promise<void>) {
  const result = (queues.get(sessionId) ?? Promise.resolve()).then(operation);
  const tail = result.catch(() => {});
  queues.set(sessionId, tail);
  void tail.then(() => { if (queues.get(sessionId) === tail) queues.delete(sessionId); });
  return result;
}

function connected(target: ActuatorTestTarget) {
  const state = useSessionStore.getState();
  return state.sessionsById[target.sessionId]?.transport.kind !== 'file'
    && state.sessionStatusById[target.sessionId] === 'connected'
    && (state.sessionGenerationById[target.sessionId] ?? 0) === target.generation
    && (!target.peerId || state.peersBySession[target.sessionId]?.some(peer => peer.peerId === target.peerId && peer.connected));
}

export function startActuatorTest(target: ActuatorTestTarget, latest: () => ActuatorTestValues, onError: (message: string) => void) {
  let closed = false;
  let attempted = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const command = (action: 'start' | 'update' | 'stop') => sendSessionProtocolCommand({
    sessionId: target.sessionId, generation: target.generation, peerId: target.peerId,
    commandId: `mavlink.actuator-test.${action}`,
    payload: { systemId: target.systemId, componentId: target.componentId, ...(action === 'stop' ? {} : latest()) },
  });
  const close = () => {
    closed = true;
    clearTimeout(timer);
    return enqueue(target.sessionId, async () => {
      if (attempted && connected(target)) await command('stop');
      attempted = false;
    });
  };
  const update = async (action: 'start' | 'update') => {
    try {
      await enqueue(target.sessionId, async () => {
        if (closed) return;
        if (!connected(target)) throw new Error('Device disconnected. Sending stopped.');
        attempted = true;
        await command(action);
      });
      // Rust sends at 20 Hz; this refresh keeps it tied to a live test view.
      if (!closed) timer = setTimeout(() => { void update('update'); }, 100);
    } catch (error) {
      if (!closed) {
        onError(String(error));
        void close().catch(() => {});
      }
    }
  };
  void update('start');
  return { close };
}
