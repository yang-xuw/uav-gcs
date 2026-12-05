import { useEffect } from 'react';
import type {
  ChannelDescriptor,
  ChannelSampleBatch,
  DecodedMessage,
  MavlinkParameterValue,
  RawFrameEvent,
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  SessionLogEntry,
} from '../models/session';
import type { SessionEvent } from '../models/sessionEvents';
import { appendAppLog } from '../store/useAppLogStore';
import { useSessionStore } from '../store/useSessionStore';
import { acknowledgeSessionEvents, listParsers, onSessionEvent } from './SessionBridge';

const STORE_EVENT_BATCH_DELAY_MS = 16;
const STORE_EVENT_MAX_BATCH_SIZE = 20000;
/**
 * Samples that flush without waiting for the batch timer: half of the native
 * per-worker delivery window (8 MiB of 16-byte samples). A file load then applies
 * and acknowledges frames while the producer fills the other half, instead of
 * idling for the timer once per window. Live streams rarely reach it.
 */
const STORE_SAMPLE_FLUSH_COUNT = 262_144;

interface EventBatcher<T> {
  push: (events: T[], applied?: () => void) => void;
  flush: () => void;
  cancel: () => void;
}

/** `weight` sizes each event against `maxWeight`; by default every event counts once. */
function createEventBatcher<T>(
  apply: (events: T[]) => void,
  weight: (event: T) => number = () => 1,
  maxWeight = STORE_EVENT_MAX_BATCH_SIZE,
): EventBatcher<T> {
  let buffer: T[] = [];
  let pending = 0;
  let completions: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const events = buffer;
    const done = completions;
    buffer = [];
    pending = 0;
    completions = [];
    if (events.length) apply(events);
    done.forEach(callback => callback());
  };

  return {
    push(events, applied) {
      for (const event of events) {
        if (pending >= maxWeight) flush();
        buffer.push(event);
        pending += weight(event);
      }
      if (applied) completions.push(applied);
      if (pending >= maxWeight || events.length === 0) flush();
      else if (!timer) timer = setTimeout(flush, STORE_EVENT_BATCH_DELAY_MS);
    },
    flush,
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      buffer = [];
      pending = 0;
      completions.splice(0).forEach(callback => callback());
    },
  };
}

/**
 * Subscribe once at app level for generic session events.
 * Uses a disposal flag to handle race conditions between async listener
 * registration and React cleanup (StrictMode, remount, etc.).
 */
export function useSessionEvents() {
  useEffect(() => {
    let disposed = false;
    const unsubs: (() => void)[] = [];
    let acknowledgements: { deliveryId: number; error?: string; }[] = [];
    let acknowledgementScheduled = false;
    const acknowledge = (event: SessionEvent) => {
      if (event.deliveryId === undefined) return;
      const state = useSessionStore.getState();
      const error = state.sessionGenerationById[event.sessionId] === event.generation
        ? state.cacheErrorsBySession[event.sessionId] : undefined;
      acknowledgements.push({ deliveryId: event.deliveryId, error });
      if (acknowledgementScheduled) return;
      acknowledgementScheduled = true;
      queueMicrotask(() => {
        acknowledgementScheduled = false;
        const pending = acknowledgements;
        acknowledgements = [];
        void acknowledgeSessionEvents(pending, useSessionStore.getState().cacheEstimatedBytes).catch(error => appendAppLog({
          level: 'error', scope: 'session-events', message: `Could not acknowledge telemetry: ${String(error)}`,
        }));
      });
    };
    const rawFrameBatcher = createEventBatcher<RawFrameEvent>(
      (events) => useSessionStore.getState().applyRawFrames(events),
    );
    const decodedMessageBatcher = createEventBatcher<DecodedMessage>(
      (events) => useSessionStore.getState().applyDecodedMessages(events),
    );
    const channelDescriptorBatcher = createEventBatcher<ChannelDescriptor>(
      (events) => useSessionStore.getState().applyChannelDescriptors(events),
    );
    const channelSampleBatcher = createEventBatcher<ChannelSampleBatch>(
      (batches) => useSessionStore.getState().applyChannelSamples(batches),
      batch => batch.numbers.length / 2,
      STORE_SAMPLE_FLUSH_COUNT,
    );
    const logBatcher = createEventBatcher<SessionLogEntry>(
      (events) => useSessionStore.getState().applyLogs(events),
    );
    const mavlinkParamBatcher = createEventBatcher<MavlinkParameterValue>(
      (events) => useSessionStore.getState().applyMavlinkParams(events),
    );
    const remoteLogProgressBatcher = createEventBatcher<RemoteLogDownloadProgress>(
      (events) => useSessionStore.getState().applyRemoteLogDownloadProgress(events),
    );
    const remoteLogDeleteBatcher = createEventBatcher<RemoteLogDeleteProgress>(
      (events) => useSessionStore.getState().applyRemoteLogDeleteProgress(events),
    );
    const batchers = [
      rawFrameBatcher,
      decodedMessageBatcher,
      channelDescriptorBatcher,
      channelSampleBatcher,
      logBatcher,
      mavlinkParamBatcher,
      remoteLogProgressBatcher,
      remoteLogDeleteBatcher,
    ];

    // Load parser list on startup.
    listParsers()
      .then((descriptors) => {
        if (!disposed) {
          useSessionStore.getState().setParserDescriptors(descriptors);
        }
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        appendAppLog({
          level: 'error',
          scope: 'startup',
          message: `Failed to load parser descriptors: ${message}`,
        });
      });

    const register = (promise: Promise<() => void>) => {
      promise.then((unsub) => {
        if (disposed) {
          unsub();
        } else {
          unsubs.push(unsub);
        }
      }).catch((error) => {
        if (!disposed) appendAppLog({ level: 'error', scope: 'session-events', message: String(error) });
      });
    };

    register(onSessionEvent((event) => {
      if (disposed) { acknowledge(event); return; }
      const state = useSessionStore.getState();
      if (!state.sessionsById[event.sessionId]) { acknowledge(event); return; }
      const currentGeneration = state.sessionGenerationById[event.sessionId] ?? 0;
      if (event.generation < currentGeneration) { acknowledge(event); return; }
      if (event.generation > currentGeneration) {
        // Drain accepted data before a new connection resets its buffers.
        batchers.forEach(batcher => batcher.flush());
        useSessionStore.setState(current => ({
          sessionGenerationById: { ...current.sessionGenerationById, [event.sessionId]: event.generation },
        }));
      }
      if (state.cacheErrorsBySession[event.sessionId] && event.generation === currentGeneration
        && !(event.name === 'session-status' && ['connecting', 'loading'].includes(event.payload.status))) {
        acknowledge(event);
        return;
      }
      const store = useSessionStore.getState();
      switch (event.name) {
        case 'session-log-parameter-snapshot': store.applyLogParameterSnapshot(event.payload); acknowledge(event); break;
        case 'session-status':
          batchers.forEach(batcher => batcher.flush());
          store.applySessionStatus(event.payload);
          acknowledge(event);
          break;
        case 'session-repeat-send': store.applySessionRepeatSend(event.payload); acknowledge(event); break;
        case 'session-raw-frames': rawFrameBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-decoded-messages': decodedMessageBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-channel-descriptors': channelDescriptorBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-channel-samples': channelSampleBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-logs': logBatcher.push(Array.isArray(event.payload) ? event.payload : [event.payload], () => acknowledge(event)); break;
        case 'session-mavlink-params': mavlinkParamBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-mavlink-param-activity': mavlinkParamBatcher.flush(); store.applyParameterActivity(event.payload); acknowledge(event); break;
        case 'session-mavlink-param-batch': mavlinkParamBatcher.flush(); store.applyParameterBatches(event.payload); acknowledge(event); break;
        case 'session-mavlink-param-definitions': mavlinkParamBatcher.flush(); store.applyParameterDefinitions(event.payload); acknowledge(event); break;
        case 'session-mavlink-shell-output': store.applyMavlinkShellOutput(event.payload); acknowledge(event); break;
        case 'session-mavlink-message-interval': store.applyMessageIntervals(event.payload); acknowledge(event); break;
        case 'session-mavlink-autopilot-versions': store.applyMavlinkAutopilotVersions(event.payload); acknowledge(event); break;
        case 'session-peers': store.applySessionPeers(event.payload.sessionId, event.payload.peers); acknowledge(event); break;
        case 'session-remote-log-catalog': store.applyRemoteLogCatalog(event.payload); acknowledge(event); break;
        case 'session-remote-log-download-progress': remoteLogProgressBatcher.push(event.payload, () => acknowledge(event)); break;
        case 'session-remote-log-delete-progress': remoteLogDeleteBatcher.push(event.payload, () => acknowledge(event)); break;
      }
    }, (error) => appendAppLog({
      level: 'error', scope: 'session-events', message: `Could not decode numeric samples: ${String(error)}`,
    })));

    return () => {
      disposed = true;
      batchers.forEach((batcher) => batcher.flush());
      batchers.forEach((batcher) => batcher.cancel());
      unsubs.forEach((fn) => fn());
    };
  }, []);
}
