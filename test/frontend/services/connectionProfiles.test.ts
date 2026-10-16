import type { SessionConfig } from '@src/models/session';
import {
  isConnectionProfile,
  loadConnectionProfiles,
  saveConnectionProfiles,
} from '@src/services/connectionProfiles';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it } from 'vitest';

const serialProfile: SessionConfig = {
  id: 'serial-1',
  name: 'Vehicle',
  transport: { kind: 'serial', port: '/dev/ttyUSB0', baudRate: 115200 },
  parser: { id: 'mavlink' },
};

describe('connection profile persistence', () => {
  beforeEach(() => window.localStorage.clear());

  it('persists live profiles but excludes file sessions', () => {
    saveConnectionProfiles([
      serialProfile,
      {
        id: 'file-1',
        name: 'flight.hlog',
        transport: { kind: 'file', path: '/tmp/flight.hlog', readOnly: true },
        parser: { id: 'hlog' },
      },
    ]);

    expect(loadConnectionProfiles()).toEqual([serialProfile]);
  });

  it('rejects malformed and file-backed profiles', () => {
    expect(isConnectionProfile(serialProfile)).toBe(true);
    expect(isConnectionProfile({ ...serialProfile, transport: { kind: 'file' } })).toBe(false);
    expect(isConnectionProfile({ ...serialProfile, parser: {} })).toBe(false);
  });

  it('restores edited cache settings from saved connection profiles', () => {
    useSessionStore.setState(useSessionStore.getInitialState(), true);
    useSessionStore.getState().addSession(serialProfile);
    useSessionStore.getState().setRawFrameLimit(serialProfile.id, 1200);
    useSessionStore.getState().setChannelSampleLimit(serialProfile.id, 3000);
    const saved = useSessionStore.getState().sessionsById[serialProfile.id];
    saveConnectionProfiles([saved]);
    useSessionStore.setState(useSessionStore.getInitialState(), true);
    for (const profile of loadConnectionProfiles()) useSessionStore.getState().addSession(profile);
    expect(useSessionStore.getState().sessionsById[serialProfile.id].limits).toEqual(saved.limits);
  });
});
