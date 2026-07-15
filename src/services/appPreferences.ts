import { applyTheme, type AppTheme } from './theme';

export type ThemePreference = 'system' | AppTheme;
export type UiDensity = 'comfortable' | 'compact';
export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppPreferences {
  theme: ThemePreference;
  density: UiDensity;
  restoreWorkspace: boolean;
  autoRecoveryEnabled: boolean;
  sidebarCollapsed: boolean;
  appLogLevel: AppLogLevel;
  appLogLimit: number;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  theme: 'system',
  density: 'comfortable',
  restoreWorkspace: false,
  autoRecoveryEnabled: false,
  sidebarCollapsed: false,
  appLogLevel: 'debug',
  appLogLimit: 500,
};

const STORAGE_KEY = 'uav-gcs-preferences';
const LEGACY_THEME_STORAGE_KEY = 'uav-gcs-theme';
const APP_LOG_LIMITS = [200, 500, 1000, 2000] as const;

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'dark' || value === 'light';
}

function isDensity(value: unknown): value is UiDensity {
  return value === 'comfortable' || value === 'compact';
}

function isAppLogLevel(value: unknown): value is AppLogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error';
}

function normalizeAppLogLimit(value: unknown): number {
  return APP_LOG_LIMITS.includes(value as (typeof APP_LOG_LIMITS)[number])
    ? Number(value)
    : DEFAULT_APP_PREFERENCES.appLogLimit;
}

export function loadAppPreferences(): AppPreferences {
  let stored: Partial<AppPreferences> = {};

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) stored = JSON.parse(raw) as Partial<AppPreferences>;
  } catch {
    stored = {};
  }

  const legacyTheme = window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
  const theme = isThemePreference(stored.theme)
    ? stored.theme
    : isThemePreference(legacyTheme)
      ? legacyTheme
      : DEFAULT_APP_PREFERENCES.theme;

  return {
    theme,
    density: isDensity(stored.density)
      ? stored.density
      : DEFAULT_APP_PREFERENCES.density,
    restoreWorkspace: typeof stored.restoreWorkspace === 'boolean'
      ? stored.restoreWorkspace
      : DEFAULT_APP_PREFERENCES.restoreWorkspace,
    autoRecoveryEnabled: typeof stored.autoRecoveryEnabled === 'boolean'
      ? stored.autoRecoveryEnabled
      : DEFAULT_APP_PREFERENCES.autoRecoveryEnabled,
    sidebarCollapsed: typeof stored.sidebarCollapsed === 'boolean'
      ? stored.sidebarCollapsed
      : DEFAULT_APP_PREFERENCES.sidebarCollapsed,
    appLogLevel: isAppLogLevel(stored.appLogLevel)
      ? stored.appLogLevel
      : DEFAULT_APP_PREFERENCES.appLogLevel,
    appLogLimit: normalizeAppLogLimit(stored.appLogLimit),
  };
}

export function saveAppPreferences(preferences: AppPreferences) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  window.localStorage.removeItem(LEGACY_THEME_STORAGE_KEY);
}

export function resolveTheme(preference: ThemePreference): AppTheme {
  if (preference !== 'system') return preference;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function applyVisualPreferences(preferences: AppPreferences) {
  document.documentElement.dataset.density = preferences.density;
  applyTheme(resolveTheme(preferences.theme));
}

export function initializeAppPreferences() {
  applyVisualPreferences(loadAppPreferences());
}
