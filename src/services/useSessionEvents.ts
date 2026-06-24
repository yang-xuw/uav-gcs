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
  onSessionMavlinkParams,
  onSessionPeers,
  onSessionRemoteLogCatalog,
  onSessionRemoteLogDownloadProgress,
  listParsers,
} from './SessionBridge';

/**
 * Subscribe once at app level for generic session events.
 * Uses a disposal flag to handle race conditions between async listener
 * registration and React cleanup (StrictMode, remount, etc.).
 */
export function useSessionEvents() {
  useEffect(() => {
    let disposed = false;
    const unsubs: (() => void)[] = [];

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

    register(onSessionRawFrames((events) => {
      useSessionStore.getState().applyRawFrames(events);
    }));

    register(onSessionDecodedMessages((events) => {
      useSessionStore.getState().applyDecodedMessages(events);
    }));

    register(onSessionChannelDescriptors((events) => {
      useSessionStore.getState().applyChannelDescriptors(events);
    }));

    register(onSessionChannelSamples((events) => {
      useSessionStore.getState().applyChannelSamples(events);
    }));

    register(onSessionLogs((events) => {
      useSessionStore.getState().applyLogs(events);
    }));

    register(onSessionMavlinkParams((events) => {
      useSessionStore.getState().applyMavlinkParams(events);
    }));

    register(onSessionPeers((event) => {
      useSessionStore.getState().applySessionPeers(event.sessionId, event.peers);
    }));

    register(onSessionRemoteLogCatalog((events) => {
      useSessionStore.getState().applyRemoteLogCatalog(events);
    }));

    register(onSessionRemoteLogDownloadProgress((events) => {
      useSessionStore.getState().applyRemoteLogDownloadProgress(events);
    }));

    return () => {
      disposed = true;
      unsubs.forEach((fn) => fn());
    };
  }, []);
}
