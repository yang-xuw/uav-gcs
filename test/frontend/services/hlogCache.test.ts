import { MIB } from '@src/models/bufferLimits';
import type { ChannelDescriptor, ChannelSample, DecodedMessage, SessionLogEntry } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { sampleBatches } from '../fixtures/channelSamples';

// Events exported by the ignored inspect_local_hlog Rust test, without a private log in the repository.
it.skipIf(!process.env.UAV_GCS_HLOG_OUTPUT)('keeps the real HLOG parser output compact even with a 128 MiB budget', () => {
  const events = JSON.parse(readFileSync(process.env.UAV_GCS_HLOG_OUTPUT!, 'utf8')) as {
    descriptors: ChannelDescriptor[]; samples: ChannelSample[]; messages: DecodedMessage[]; logs: SessionLogEntry[];
  };
  const sessionId = '00000000-0000-4000-8000-000000000019';
  for (const collection of Object.values(events)) for (const item of collection) item.sessionId = sessionId;
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.setState({ cacheBudgetBytes: 128 * MIB });
  const store = useSessionStore.getState();
  store.addSession({
    id: sessionId,
    name: 'Local HLOG',
    parser: { id: 'hlog' },
    transport: { kind: 'file', path: '/local.hlog', readOnly: true },
  });
  store.applySessionStatus({ sessionId, status: 'loading' });
  store.applyChannelDescriptors(events.descriptors);
  store.applyDecodedMessages(events.messages);
  for (let offset = 0; offset < events.samples.length; offset += 2000) {
    store.applyChannelSamples(sampleBatches(events.samples.slice(offset, offset + 2000)));
  }
  store.applyLogs(events.logs);
  store.applySessionStatus({ sessionId, status: 'ready' });
  const state = useSessionStore.getState();
  console.log({
    cacheMiB: state.cacheEstimatedBytes / MIB,
    status: state.sessionStatusById[sessionId],
    error: state.cacheErrorsBySession[sessionId],
  });
  expect(state.cacheErrorsBySession[sessionId]).toBeUndefined();
  expect(state.sessionStatusById[sessionId]).toBe('ready');
  expect(state.cacheUsageBySession[sessionId].samples).toBe(events.samples.length);
  expect(state.cacheUsageBySession[sessionId].evictedSamples).toBe(0);
  const byChannel = new Map<string, ChannelSample[]>();
  for (const sample of events.samples) {
    let samples = byChannel.get(sample.channelKey);
    if (!samples) { samples = []; byChannel.set(sample.channelKey, samples); }
    samples.push(sample);
  }
  for (const [channelKey, samples] of byChannel) {
    expect(state.channelSamplesBySession[sessionId][channelKey].toArray()).toEqual(samples);
  }
}, 15000);
