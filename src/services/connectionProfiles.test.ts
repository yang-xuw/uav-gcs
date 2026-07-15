import { beforeEach, describe, expect, it } from 'vitest';
import {
  isConnectionProfile,
  loadConnectionProfiles,
  saveConnectionProfiles,
} from './connectionProfiles';
import type { SessionConfig } from './SessionBridge';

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
});
