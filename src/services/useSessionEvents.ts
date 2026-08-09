import { useEffect } from 'react';
import { useSessionStore } from '../store/useSessionStore';
import { appendAppLog } from '../store/useAppLogStore';
import {
  onSessionStatus,
  onSessionRawFrames,
  onSessionDecodedMessages,
  onSessionChannelDescriptors,
  onSessionChannelSamples,
  onSessionLogs,
  onSessionMavlinkAutopilotVersions,
  onSessionMavlinkParams,
  onSessionPeers,
  onSessionRemoteLogCatalog,
  onSessionRemoteLogDeleteProgress,
  onSessionRemoteLogDownloadProgress,
  onSessionRepeatSend,
  listParsers,
  type ChannelDescriptor,
  type ChannelSample,
  type DecodedMessage,
  type MavlinkParameterValue,
  type RawFrameEvent,
  type RemoteLogDeleteProgress,
  type RemoteLogDownloadProgress,
  type SessionLogEntry,
} from './SessionBridge';

const STORE_EVENT_BATCH_DELAY_MS = 16;
const STORE_EVENT_MAX_BATCH_SIZE = 20000;

interface EventBatcher<T> {
  push: (events: T[]) => void;
  flush: () => void;
  cancel: () => void;
}

function createEventBatcher<T>(apply: (events: T[]) => void): EventBatcher<T> {
  let buffer: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (buffer.length === 0) return;
    const events = buffer;
    buffer = [];
    apply(events);
  };

  return {
    push(events) {
      if (events.length === 0) return;
      for (const event of events) {
        buffer.push(event);
      }
      if (buffer.length >= STORE_EVENT_MAX_BATCH_SIZE) {
        flush();
        return;
      }
      if (!timer) {
        timer = setTimeout(flush, STORE_EVENT_BATCH_DELAY_MS);
      }
    },
    flush,
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      buffer = [];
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
    const rawFrameBatcher = createEventBatcher<RawFrameEvent>(
      (events) => useSessionStore.getState().applyRawFrames(events),
    );
    const decodedMessageBatcher = createEventBatcher<DecodedMessage>(
      (events) => useSessionStore.getState().applyDecodedMessages(events),
    );
    const channelDescriptorBatcher = createEventBatcher<ChannelDescriptor>(
      (events) => useSessionStore.getState().applyChannelDescriptors(events),
    );
    const channelSampleBatcher = createEventBatcher<ChannelSample>(
      (events) => useSessionStore.getState().applyChannelSamples(events),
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
      });
    };

    register(onSessionStatus((event) => {
      useSessionStore.getState().applySessionStatus(event);
    }));

    register(onSessionRepeatSend((event) => {
      useSessionStore.getState().applySessionRepeatSend(event);
    }));

    register(onSessionRawFrames((events) => {
      if (!disposed) rawFrameBatcher.push(events);
    }));

    register(onSessionDecodedMessages((events) => {
      if (!disposed) decodedMessageBatcher.push(events);
    }));

    register(onSessionChannelDescriptors((events) => {
      if (!disposed) channelDescriptorBatcher.push(events);
    }));

    register(onSessionChannelSamples((events) => {
      if (!disposed) channelSampleBatcher.push(events);
    }));

    register(onSessionLogs((events) => {
      if (!disposed) logBatcher.push(events);
    }));

    register(onSessionMavlinkParams((events) => {
      if (!disposed) mavlinkParamBatcher.push(events);
    }));

    register(onSessionMavlinkAutopilotVersions((events) => {
      if (!disposed) useSessionStore.getState().applyMavlinkAutopilotVersions(events);
    }));

    register(onSessionPeers((event) => {
      useSessionStore.getState().applySessionPeers(event.sessionId, event.peers);
    }));

    register(onSessionRemoteLogCatalog((events) => {
      useSessionStore.getState().applyRemoteLogCatalog(events);
    }));

    register(onSessionRemoteLogDownloadProgress((events) => {
      if (!disposed) remoteLogProgressBatcher.push(events);
    }));

    register(onSessionRemoteLogDeleteProgress((events) => {
      if (!disposed) remoteLogDeleteBatcher.push(events);
    }));

    return () => {
      disposed = true;
      batchers.forEach((batcher) => batcher.flush());
      batchers.forEach((batcher) => batcher.cancel());
      unsubs.forEach((fn) => fn());
    };
  }, []);
}
