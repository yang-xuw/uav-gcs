import { messageIntervalKey } from '../../models/mavlink/messageInterval';
import { parameterSourceKey } from '../../models/parameters';
import { useSessionStore } from '../../store/useSessionStore';
import { intervalFromRate, messageRateTarget, setMessageInterval } from '../mavlink/messageIntervals';
import { trackDeviceOperation } from './deviceProgress';
import { deviceIdentity, deviceSchema, pageInputs, pageOf, pagingProperties, requireDevice, stringInput,
  type DeviceIdentity } from './deviceTarget';
import { finishIncompleteTask } from './jobs';
import type { AutomationTool } from './types';

function requestedInterval(mode: unknown, rateHz: unknown, minIntervalUs: number) {
  if (mode === 'rate') {
    if (typeof rateHz !== 'number') throw new Error('Supply the rate in Hz.');
    return intervalFromRate(rateHz, minIntervalUs);
  }
  if (rateHz !== undefined) throw new Error('Use rateHz with the rate mode.');
  if (mode === 'disable') return -1;
  if (mode === 'default') return 0;
  throw new Error('Choose rate, disable, or default.');
}

function observedStream(identity: DeviceIdentity, messageKey: string) {
  const state = useSessionStore.getState();
  requireDevice(identity, state);
  const message = state.decodedGroupsBySession[identity.sessionId]?.[messageKey]?.lastMessage;
  const stream = message && messageRateTarget(message);
  if (!stream || parameterSourceKey(stream) !== parameterSourceKey(identity)
    || stream.generation !== identity.generation || stream.peerConnectedAtMs !== identity.peerConnectedAtMs) {
    throw new Error('Select a currently observed message from this exact MAVLink source.');
  }
  const previous = state.messageIntervalsBySession[identity.sessionId]?.[messageIntervalKey(stream)];
  return { stream, previous };
}

export const rateTools: AutomationTool[] = [
  {
    name: 'device_message_streams',
    description: 'List observed streams eligible for message-rate control and their last requested interval status.',
    scope: 'device_read',
    effect: 'read',
    inputSchema: deviceSchema(pagingProperties),
    run(args) {
      const identity = deviceIdentity(args);
      const state = useSessionStore.getState();
      requireDevice(identity, state);
      const { offset, limit } = pageInputs(args);
      const key = parameterSourceKey(identity);
      const messages = Object.values(state.decodedGroupsBySession[identity.sessionId] ?? {}).flatMap(group => {
        const target = messageRateTarget(group.lastMessage);
        if (!target || parameterSourceKey(target) !== key) return [];
        const status = state.messageIntervalsBySession[identity.sessionId]?.[messageIntervalKey(target)];
        return [{ messageKey: target.messageKey, messageId: target.messageId, name: target.messageName,
          minimumIntervalUs: target.minIntervalUs, receivedCount: group.count, lastSeenMs: group.lastSeenMs, status: status ?? null }];
      });
      return pageOf(messages, offset, limit);
    },
  },
  {
    name: 'device_message_rate_set',
    description: 'Change the rate of a currently observed MAVLink message. The result reports device acceptance, rejection, or missing acknowledgement.',
    scope: 'device_maintenance',
    effect: 'destructive-idempotent',
    inputSchema: deviceSchema({
      messageKey: { type: 'string', minLength: 1 },
      mode: { type: 'string', enum: ['rate', 'disable', 'default'] },
      rateHz: { type: 'number', exclusiveMinimum: 0 },
    }, ['messageKey', 'mode']),
    run(args, context) {
      const identity = deviceIdentity(args);
      const messageKey = stringInput(args.messageKey, 'messageKey');
      return context.startTask('Change vehicle message rate', async task => {
        const { stream, previous } = observedStream(identity, messageKey);
        const intervalUs = requestedInterval(args.mode, args.rateHz, stream.minIntervalUs);
        await task.checkAccess();
        const current = observedStream(identity, messageKey);
        if (stream.messageId !== current.stream.messageId || stream.messageName !== current.stream.messageName
          || stream.minIntervalUs !== current.stream.minIntervalUs || previous !== current.previous) {
          throw new Error('The stream or its requested rate changed before submission.');
        }
        task.setCancellable(false);
        task.update({ state: 'sending', messageKey, intervalUs });
        const requestId = await setMessageInterval(current.stream, intervalUs);
        const result = await trackDeviceOperation(task, state => {
          requireDevice(identity, state);
          const status = state.messageIntervalsBySession[identity.sessionId]?.[messageIntervalKey(stream)];
          if (!status || status.requestId !== requestId) throw new Error('The message rate request was replaced.');
          return { progress: status, active: status.state === 'pending' };
        }, 30_000);
        if (result.state === 'unconfirmed') finishIncompleteTask('unconfirmed', result, result.message ?? undefined);
        if (result.state !== 'accepted') finishIncompleteTask('failed', result, result.message ?? undefined);
        return result;
      });
    },
  },
];
