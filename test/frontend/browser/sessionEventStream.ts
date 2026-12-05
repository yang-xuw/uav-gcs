import type { SessionEvent } from '../../../src/models/sessionEvents';

interface SessionEventChannel { onmessage: (message: SessionEvent) => void; }

let channel: SessionEventChannel | null = null;
const pending: SessionEvent[] = [];

/** Handles the app's stream subscription inside a mocked IPC handler. */
export function subscribeSessionEvents(command: string, args: unknown): boolean {
  if (command !== 'subscribe_session_events') return false;
  channel = (args as { channel: SessionEventChannel; }).channel;
  pending.splice(0).forEach(event => channel!.onmessage(event));
  return true;
}

/** Delivers one JSON event on the mocked native session stream. */
export async function deliverSessionEvent(event: SessionEvent): Promise<void> {
  if (channel) channel.onmessage(event);
  else pending.push(event);
}
