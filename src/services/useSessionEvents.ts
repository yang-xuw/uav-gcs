import { useEffect } from 'react';
import { useSessionStore } from '../store/useSessionStore';
import {
  onSessionStatus,
  onSessionRawFrames,
  onSessionDecodedMessages,
  onSessionChannelDescriptors,
  onSessionChannelSamples,
  onSessionLogs,
  listParsers,
} from './SessionBridge';

let initialized = false;

/**
 * Subscribe once at app level for generic session events.
 * Routes all event payloads into useSessionStore.
 */
export function useSessionEvents() {
  useEffect(() => {
    // Run only once globally.
    if (initialized) return;
    initialized = true;

    const unsubs: (() => void)[] = [];

    // Load parser list on startup.
    listParsers().then((descriptors) => {
      useSessionStore.getState().setParserDescriptors(descriptors);
    }).catch(console.error);

    onSessionStatus((event) => {
      useSessionStore.getState().applySessionStatus(event);
    }).then((u) => unsubs.push(u));

    onSessionRawFrames((events) => {
      useSessionStore.getState().applyRawFrames(events);
    }).then((u) => unsubs.push(u));

    onSessionDecodedMessages((events) => {
      useSessionStore.getState().applyDecodedMessages(events);
    }).then((u) => unsubs.push(u));

    onSessionChannelDescriptors((events) => {
      useSessionStore.getState().applyChannelDescriptors(events);
    }).then((u) => unsubs.push(u));

    onSessionChannelSamples((events) => {
      useSessionStore.getState().applyChannelSamples(events);
    }).then((u) => unsubs.push(u));

    onSessionLogs((events) => {
      useSessionStore.getState().applyLogs(events);
    }).then((u) => unsubs.push(u));

    return () => {
      unsubs.forEach((fn) => fn());
      initialized = false;
    };
  }, []);
}
