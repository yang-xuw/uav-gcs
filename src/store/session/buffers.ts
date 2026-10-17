import type { DecodedMessage } from '../../models/session';
import { MAX_RATE_TIMESTAMPS_PER_GROUP } from './defaults';

export function appendBounded<T>(current: T[], incoming: T[], maxLength: number): T[] {
  const combinedLength = current.length + incoming.length;
  const retainedLength = Math.min(combinedLength, maxLength);
  const droppedLength = combinedLength - retainedLength;
  const currentStart = Math.min(droppedLength, current.length);
  const incomingStart = Math.max(0, droppedLength - current.length);
  const next = new Array<T>(retainedLength);
  let nextIndex = 0;

  for (let index = currentStart; index < current.length; index += 1) {
    next[nextIndex] = current[index];
    nextIndex += 1;
  }
  for (let index = incomingStart; index < incoming.length; index += 1) {
    next[nextIndex] = incoming[index];
    nextIndex += 1;
  }

  return next;
}

export function appendRecentTimestamps(
  current: number[],
  incoming: number[],
  cutoff: number,
): number[] {
  const retained = current.filter((timestamp) => timestamp > cutoff);
  for (const timestamp of incoming) {
    if (timestamp > cutoff) retained.push(timestamp);
  }
  return retained.slice(-MAX_RATE_TIMESTAMPS_PER_GROUP);
}

export function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

export function decodedMessageCountDelta(message: DecodedMessage): number {
  const recordCount = message.meta?.recordCount ?? message.meta?.hlogRecordCount;
  if (
    typeof recordCount === 'number'
    && Number.isSafeInteger(recordCount)
    && recordCount > 0
  ) {
    return recordCount;
  }
  return 1;
}
