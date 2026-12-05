import type { Channel } from '@tauri-apps/api/core';
import { mockIPC } from '@tauri-apps/api/mocks';
import type { SessionStatus } from '@src/models/session';
import type { SessionEvent } from '@src/models/sessionEvents';
import { onSessionEvent } from '@src/services/SessionBridge';
import { expect, it } from 'vitest';
import { channelSampleFrames } from '../fixtures/sessionContracts.generated';

// Exercises the real Tauri Channel class; only the IPC transport is mocked.
const subscriptions: Channel<unknown>[] = [];
mockIPC((command, args) => {
  if (command !== 'subscribe_session_events') throw new Error(`Unexpected command ${command}`);
  subscriptions.push((args as { channel: Channel<unknown>; }).channel);
});
const internals = (window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => void; }; }).__TAURI_INTERNALS__;
const status = (status: SessionStatus): SessionEvent => ({ sessionId: 's', generation: 2, name: 'session-status', payload: { sessionId: 's', status } });

it('subscribes once and keeps binary sample frames ordered with later JSON events', async () => {
  const received: SessionEvent[] = [];
  const other: string[] = [];
  const invalid: unknown[] = [];
  const stopFirst = await onSessionEvent(event => received.push(event), error => invalid.push(error));
  const stopSecond = await onSessionEvent(event => other.push(event.name));
  expect(subscriptions).toHaveLength(1);
  const channel = subscriptions[0];

  // A large frame is fetched separately; the channel index still applies it before the later status.
  internals.runCallback(channel.id, { index: 1, message: status('ready') });
  expect(received).toEqual([]);
  internals.runCallback(channel.id, { index: 0, message: new Uint8Array(channelSampleFrames[0]).buffer });
  expect(received.map(event => event.name)).toEqual(['session-channel-samples', 'session-status']);
  const samples = received[0];
  expect(samples.name === 'session-channel-samples' && [...samples.payload[0].numbers]).toEqual([1.125, 1.25]);

  internals.runCallback(channel.id, { index: 2, message: new Uint8Array([1, 2, 3, 4]).buffer });
  expect(invalid).toHaveLength(1);
  expect(received).toHaveLength(2);

  stopFirst();
  internals.runCallback(channel.id, { index: 3, message: status('idle') });
  expect(received).toHaveLength(2);
  expect(other).toEqual(['session-channel-samples', 'session-status', 'session-status']);
  stopSecond();
});
