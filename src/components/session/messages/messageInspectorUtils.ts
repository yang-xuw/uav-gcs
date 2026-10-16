import { RATE_WINDOW_MS } from '../../../store/session/defaults';
import type { DecodedMessageGroup } from '../../../store/session/types';

export function formatMessageTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  const milliseconds = String(date.getMilliseconds()).padStart(3, '0');
  return `${hours}:${minutes}:${seconds}.${milliseconds}`;
}

export function computeMessageRate(timestamps: number[], now: number): number {
  const cutoff = now - RATE_WINDOW_MS;
  const count = timestamps.filter((timestamp) => timestamp > cutoff).length;
  return count / (RATE_WINDOW_MS / 1000);
}

export function sortMessageGroups(
  groups: Record<string, DecodedMessageGroup>,
): DecodedMessageGroup[] {
  return Object.values(groups).sort((a, b) => {
    const nameComparison = a.messageName.localeCompare(
      b.messageName,
      undefined,
      { sensitivity: 'base' },
    );
    return nameComparison !== 0
      ? nameComparison
      : a.messageKey.localeCompare(b.messageKey);
  });
}

export function matchesGenericMessageQuery(
  group: DecodedMessageGroup,
  query: string,
): boolean {
  if (group.messageName.toLowerCase().includes(query)) return true;
  if (group.messageKey.toLowerCase().includes(query)) return true;

  for (const [key, value] of Object.entries(group.lastMessage.meta ?? {})) {
    if (key.toLowerCase().includes(query)) return true;
    if (value !== null && String(value).toLowerCase().includes(query)) return true;
  }

  return false;
}

