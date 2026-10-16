import type { SessionRepeatSendEvent } from '../../models/session';

export function formatRepeatSendProgress(event: SessionRepeatSendEvent): string {
  const sent = event.sentCount.toLocaleString();
  return event.totalCount === undefined
    ? `${sent} / ∞`
    : `${sent} / ${event.totalCount.toLocaleString()}`;
}

