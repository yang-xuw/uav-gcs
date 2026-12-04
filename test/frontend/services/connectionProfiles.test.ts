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
    const saved = useSessionStore.getState().sessionsById[serialProfile.id];
    saveConnectionProfiles([saved]);
    useSessionStore.setState(useSessionStore.getInitialState(), true);
    for (const profile of loadConnectionProfiles()) useSessionStore.getState().addSession(profile);
    expect(useSessionStore.getState().sessionsById[serialProfile.id].limits).toEqual(saved.limits);
  });
});

it('migrates the old default while preserving other old limits and new manual choices', () => {
  const capped = { ...serialProfile, limits: { rawFrames: 10_000 } };
  window.localStorage.setItem('uav-gcs-connection-profiles-v1', JSON.stringify({
    version: 1, profiles: [capped, { ...serialProfile, id: 'other', limits: { rawFrames: 15000 } }],
  }));
  expect(loadConnectionProfiles().map(profile => profile.limits?.rawFrames)).toEqual([null, 15000]);
  saveConnectionProfiles([capped]);
  expect(loadConnectionProfiles()[0].limits?.rawFrames).toBe(10_000);
});
