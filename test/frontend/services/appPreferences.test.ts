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
      plot3DWorldFrame: 'north-up',
      plot3DBodyFrame: 'xyz',
      plot3DRotationDirection: 'reverse',
    }));

    expect(loadAppPreferences()).toEqual(DEFAULT_APP_PREFERENCES);
  });

  it('round-trips the crash recovery preference', () => {
    saveAppPreferences({ ...DEFAULT_APP_PREFERENCES, autoRecoveryEnabled: true });
    expect(loadAppPreferences().autoRecoveryEnabled).toBe(true);
  });

  it('keeps the PX4 coordinate convention for existing installations and persists custom 3D defaults', () => {
    window.localStorage.setItem('uav-gcs-preferences', JSON.stringify({ theme: 'dark', sidebarWidth: 300 }));
    expect(loadAppPreferences()).toEqual({ ...DEFAULT_APP_PREFERENCES, theme: 'dark', sidebarWidth: 300 });

    const preferences = {
      ...loadAppPreferences(),
      plot3DWorldFrame: 'enu' as const,
      plot3DBodyFrame: 'flu' as const,
      plot3DRotationDirection: 'world-to-body' as const,
    };
    saveAppPreferences(preferences);
    expect(loadAppPreferences()).toEqual(preferences);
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
