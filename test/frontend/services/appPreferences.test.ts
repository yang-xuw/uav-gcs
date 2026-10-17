import {
  DEFAULT_APP_PREFERENCES,
  loadAppPreferences,
  saveAppPreferences,
} from '@src/services/appPreferences';
import { beforeEach, describe, expect, it } from 'vitest';

describe('application preferences', () => {
  beforeEach(() => window.localStorage.clear());

  it('uses safe defaults for malformed stored values', () => {
    window.localStorage.setItem('uav-gcs-preferences', JSON.stringify({
      theme: 'neon',
      appLogLimit: 999,
      autoRecoveryEnabled: 'yes',
    }));

    expect(loadAppPreferences()).toEqual(DEFAULT_APP_PREFERENCES);
  });

  it('round-trips the crash recovery preference', () => {
    saveAppPreferences({ ...DEFAULT_APP_PREFERENCES, autoRecoveryEnabled: true });
    expect(loadAppPreferences().autoRecoveryEnabled).toBe(true);
  });

  it('persists sidebar width and bounds invalid saved dimensions', () => {
    saveAppPreferences({ ...DEFAULT_APP_PREFERENCES, sidebarWidth: 312 });
    expect(loadAppPreferences().sidebarWidth).toBe(312);
    window.localStorage.setItem('uav-gcs-preferences', JSON.stringify({ sidebarWidth: 99999 }));
    expect(loadAppPreferences().sidebarWidth).toBe(480);
    window.localStorage.setItem('uav-gcs-preferences', JSON.stringify({ sidebarWidth: 'wide' }));
    expect(loadAppPreferences().sidebarWidth).toBe(DEFAULT_APP_PREFERENCES.sidebarWidth);
  });
});
