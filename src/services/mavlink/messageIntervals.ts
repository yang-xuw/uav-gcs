import { messageIntervalKey, messageIntervalPending, type MessageRateTarget } from '../../models/mavlink/messageInterval';
import { parameterSourceKey } from '../../models/parameters';
import type { DecodedMessage } from '../../models/session';
import { decodedMetaNumber } from '../../store/session/mavlinkStats';
import { useSessionStore } from '../../store/useSessionStore';
import type { SessionState } from '../../store/session/types';
import { sendSessionProtocolCommand } from '../SessionBridge';
import { HAMMER_MIN_STREAM_INTERVAL_US } from './hammer/profile';

export const MAX_MESSAGE_INTERVAL_US = 2_147_483_520;

export function messageRateTarget(message: DecodedMessage): MessageRateTarget | null {
  const state = useSessionStore.getState();
  const config = state.sessionsById[message.sessionId];
  if (!config || config.parser.id !== 'mavlink' || config.transport.kind === 'file') return null;
  if (!state.decodedGroupsBySession[message.sessionId]?.[message.messageKey]) return null;
  const systemId = decodedMetaNumber(message, 'systemId');
  const componentId = decodedMetaNumber(message, 'componentId');
  const messageId = decodedMetaNumber(message, 'messageId');
  if (systemId === null || componentId === null || messageId === null
    || !Number.isInteger(systemId) || systemId < 1 || systemId > 255
    || !Number.isInteger(componentId) || componentId < 1 || componentId > 255
    || !Number.isInteger(messageId) || messageId < 1 || messageId > 0xffffff) return null;
  const source = { systemId, componentId, peerId: message.peerId };
  const hammer = state.hammerDevicesBySession[message.sessionId]?.[parameterSourceKey(source)];
  return {
    ...source,
    peerAddr: message.peerAddr,
    sessionId: message.sessionId,
    generation: state.sessionGenerationById[message.sessionId] ?? 0,
    messageId,
    messageName: message.messageName,
    messageKey: message.messageKey,
    peerConnectedAtMs: state.peersBySession[message.sessionId]?.find(peer => peer.peerId === message.peerId)?.connectedAtMs,
    minIntervalUs: hammer || message.messageName.startsWith('HAMMER_') ? HAMMER_MIN_STREAM_INTERVAL_US : 1,
  };
}

export function messageRateUnavailable(
  target: MessageRateTarget,
  state: SessionState = useSessionStore.getState(),
): string | null {
  if (!Number.isInteger(target.messageId) || target.messageId < 1 || target.messageId > 0xffffff
    || !Number.isInteger(target.systemId) || target.systemId < 1 || target.systemId > 255
    || !Number.isInteger(target.componentId) || target.componentId < 1 || target.componentId > 255) {
    return 'Invalid MAVLink message source.';
  }
  const config = state.sessionsById[target.sessionId];
  if (!config || config.parser.id !== 'mavlink' || config.transport.kind === 'file'
    || (state.sessionGenerationById[target.sessionId] ?? 0) !== target.generation) {
    return 'The connection changed. Reopen the message menu.';
  }
  if (state.sessionStatusById[target.sessionId] !== 'connected') return 'Connect to change the message rate.';
  const peer = state.peersBySession[target.sessionId]?.find(peer => peer.peerId === target.peerId);
  if (target.peerId && !peer?.connected) return 'The selected device is disconnected.';
  if (target.peerConnectedAtMs !== undefined && peer?.connectedAtMs !== target.peerConnectedAtMs) {
    return 'The connection changed. Reopen the message menu.';
  }
  if ((config.transport.kind === 'tcp-server' || config.transport.kind === 'udp') && !target.peerId) {
    return 'Select a message from a specific device.';
  }
  return null;
}

export function intervalFromRate(rateHz: number, minIntervalUs: number): number {
  if (!Number.isFinite(rateHz) || rateHz < 1_000_000 / MAX_MESSAGE_INTERVAL_US || rateHz > 1_000_000 / minIntervalUs) {
    throw new Error(`Rate must be between ${(1_000_000 / MAX_MESSAGE_INTERVAL_US).toPrecision(6)} and ${1_000_000 / minIntervalUs} Hz.`);
  }
  return Math.fround(Math.min(MAX_MESSAGE_INTERVAL_US, Math.ceil(1_000_000 / rateHz)));
}

export function messageRateAvailableAfter(target: MessageRateTarget, state: SessionState): number {
  return Object.values(state.messageIntervalsBySession[target.sessionId] ?? {}).reduce((deadline, status) => {
    const sameSource = status.peerId === target.peerId
      && status.systemId === target.systemId && status.componentId === target.componentId;
    return sameSource ? Math.max(deadline, status.availableAfterMs ?? 0) : deadline;
  }, 0);
}

export async function setMessageInterval(target: MessageRateTarget, intervalUs: number): Promise<string> {
  const unavailable = messageRateUnavailable(target);
  if (unavailable) throw new Error(unavailable);
  if (!Number.isInteger(intervalUs) || intervalUs > MAX_MESSAGE_INTERVAL_US
    || intervalUs !== -1 && intervalUs !== 0 && intervalUs < target.minIntervalUs) {
    throw new Error('Invalid message interval.');
  }
  const state = useSessionStore.getState();
  if (Date.now() < messageRateAvailableAfter(target, state)) {
    throw new Error('Waiting for the previous retry to settle. Try again shortly.');
  }
  const pending = Object.values(state.messageIntervalsBySession[target.sessionId] ?? {})
    .find(status => status.peerId === target.peerId && messageIntervalPending(status));
  if (pending && (pending.state === 'pending'
    || messageIntervalKey(pending) !== messageIntervalKey(target)
    || pending.intervalUs !== Math.fround(intervalUs))) {
    throw new Error('Finish the pending rate change on this link first.');
  }
  const request = {
    sessionId: target.sessionId,
    peerId: target.peerId,
    systemId: target.systemId,
    componentId: target.componentId,
    messageId: target.messageId,
    intervalUs: Math.fround(intervalUs),
    requestId: crypto.randomUUID(),
    state: 'pending' as const,
    timestampMs: Date.now(),
  };
  state.beginMessageIntervalRequest(request);
  try {
    await sendSessionProtocolCommand({
      sessionId: target.sessionId,
      generation: target.generation,
      peerId: target.peerId,
      commandId: 'mavlink.telemetry.interval',
      payload: {
        requestId: request.requestId,
        systemId: target.systemId,
        componentId: target.componentId,
        messageId: target.messageId,
        intervalUs: request.intervalUs,
      },
    });
  } catch (failure) {
    const current = useSessionStore.getState();
    const status = current.messageIntervalsBySession[target.sessionId]?.[messageIntervalKey(target)];
    if (status?.requestId === request.requestId && status.state === 'pending'
      && (current.sessionGenerationById[target.sessionId] ?? 0) === target.generation) {
      current.applyMessageIntervals([{ ...request, state: 'unconfirmed', message: String(failure), timestampMs: Date.now() }]);
    }
  }
  return request.requestId;
}
