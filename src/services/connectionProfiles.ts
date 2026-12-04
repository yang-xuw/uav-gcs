import type { ParserConfig, SessionConfig, TransportConfig } from '../models/session';
import { appendAppLog } from '../store/useAppLogStore';
import { useSessionStore } from '../store/useSessionStore';
import { createSession } from './sessionActions';

const STORAGE_KEY = 'uav-gcs-connection-profiles-v1';

interface StoredProfiles {
  version: 2;
  profiles: SessionConfig[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTransport(value: unknown): value is TransportConfig {
  if (!isObject(value) || typeof value.kind !== 'string') return false;
  switch (value.kind) {
    case 'serial':
      return typeof value.port === 'string' && typeof value.baudRate === 'number';
    case 'tcp-client':
    case 'tcp-server':
      return typeof value.host === 'string' && typeof value.port === 'number';
    case 'udp':
      return typeof value.localHost === 'string' && typeof value.localPort === 'number';
    default:
      return false;
  }
}

function isParser(value: unknown): value is ParserConfig {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0;
}

export function isConnectionProfile(value: unknown): value is SessionConfig {
  return isObject(value)
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.name === 'string'
    && value.name.length > 0
    && isTransport(value.transport)
    && isParser(value.parser);
}

export function loadConnectionProfiles(): SessionConfig[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const stored: unknown = JSON.parse(raw);
    if (!isObject(stored) || (stored.version !== 1 && stored.version !== 2) || !Array.isArray(stored.profiles)) {
      return [];
    }
    const profiles = stored.profiles.filter(isConnectionProfile);
    // V1 wrote the 10,000-frame default into every profile, including untouched connections.
    if (stored.version === 1) return profiles.map(profile => profile.limits?.rawFrames === 10_000
      ? { ...profile, limits: { ...profile.limits, rawFrames: null } } : profile);
    return profiles;
  } catch {
    return [];
  }
}

export function saveConnectionProfiles(profiles: SessionConfig[]) {
  const value: StoredProfiles = {
    version: 2,
    profiles: profiles.filter((profile) => profile.transport.kind !== 'file'),
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

let restorePromise: Promise<void> | null = null;
let persistenceInstalled = false;

export function initializeConnectionProfiles(): Promise<void> {
  if (restorePromise) return restorePromise;

  restorePromise = (async () => {
    for (const profile of loadConnectionProfiles()) {
      if (useSessionStore.getState().sessionsById[profile.id]) continue;
      try {
        await createSession(profile);
        useSessionStore.getState().setSessionStatusLocally(profile.id, 'idle');
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        appendAppLog({
          level: 'warn',
          scope: 'connections',
          message: `Could not restore ${profile.name}: ${message}`,
        });
      }
    }

    if (!persistenceInstalled) {
      persistenceInstalled = true;
      useSessionStore.subscribe((state, previous) => {
        if (
          state.sessionsById === previous.sessionsById
          && state.sessionOrder === previous.sessionOrder
        ) {
          return;
        }
        saveConnectionProfiles(
          state.sessionOrder
            .map((id) => state.sessionsById[id])
            .filter((profile): profile is SessionConfig => (
              Boolean(profile) && profile.transport.kind !== 'file'
            )),
        );
      });
    }
  })();

  return restorePromise;
}
