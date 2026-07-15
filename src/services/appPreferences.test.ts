import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_PREFERENCES,
  loadAppPreferences,
  saveAppPreferences,
} from './appPreferences';

describe('application preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('uses safe defaults for malformed stored values', () => {
    window.localStorage.setItem('uav-gcs-preferences', JSON.stringify({
      theme: 'neon',
      density: 'tiny',
      appLogLimit: 999,
      autoRecoveryEnabled: 'yes',
    }));

    expect(loadAppPreferences()).toEqual(DEFAULT_APP_PREFERENCES);
  });

  it('round-trips the crash recovery preference', () => {
    saveAppPreferences({ ...DEFAULT_APP_PREFERENCES, autoRecoveryEnabled: true });
    expect(loadAppPreferences().autoRecoveryEnabled).toBe(true);
  });
});
