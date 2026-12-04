import type { BodyFrame, RotationDirection, WorldFrame } from '../models/spatialPlot';
import { applyTheme, type AppTheme } from './theme';

export type ThemePreference = 'system' | AppTheme;
export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error';

export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;
export const DEFAULT_SIDEBAR_WIDTH = 256;

export function normalizeSidebarWidth(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)))
    : DEFAULT_SIDEBAR_WIDTH;
}

export interface AppPreferences {
  theme: ThemePreference;
  restoreWorkspace: boolean;
  autoRecoveryEnabled: boolean;
  mcpAutoStart: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  plot3DWorldFrame: WorldFrame;
  plot3DBodyFrame: BodyFrame;
  plot3DRotationDirection: RotationDirection;
  appLogLevel: AppLogLevel;
  appLogLimit: number;
}

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  theme: 'system',
  restoreWorkspace: false,
  autoRecoveryEnabled: false,
  mcpAutoStart: true,
  sidebarCollapsed: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  plot3DWorldFrame: 'ned',
  plot3DBodyFrame: 'frd',
  plot3DRotationDirection: 'body-to-world',
  appLogLevel: 'debug',
  appLogLimit: 500,
};

const STORAGE_KEY = 'uav-gcs-preferences';
const LEGACY_THEME_STORAGE_KEY = 'uav-gcs-theme';
const APP_LOG_LIMITS = [200, 500, 1000, 2000] as const;

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'system' || value === 'dark' || value === 'light';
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
    restoreWorkspace: typeof stored.restoreWorkspace === 'boolean'
      ? stored.restoreWorkspace
      : DEFAULT_APP_PREFERENCES.restoreWorkspace,
    autoRecoveryEnabled: typeof stored.autoRecoveryEnabled === 'boolean'
      ? stored.autoRecoveryEnabled
      : DEFAULT_APP_PREFERENCES.autoRecoveryEnabled,
    mcpAutoStart: typeof stored.mcpAutoStart === 'boolean' ? stored.mcpAutoStart : DEFAULT_APP_PREFERENCES.mcpAutoStart,
    sidebarCollapsed: typeof stored.sidebarCollapsed === 'boolean'
      ? stored.sidebarCollapsed
      : DEFAULT_APP_PREFERENCES.sidebarCollapsed,
    sidebarWidth: normalizeSidebarWidth(stored.sidebarWidth),
    plot3DWorldFrame: stored.plot3DWorldFrame === 'ned' || stored.plot3DWorldFrame === 'enu'
      ? stored.plot3DWorldFrame
      : DEFAULT_APP_PREFERENCES.plot3DWorldFrame,
    plot3DBodyFrame: stored.plot3DBodyFrame === 'frd' || stored.plot3DBodyFrame === 'flu'
      ? stored.plot3DBodyFrame
      : DEFAULT_APP_PREFERENCES.plot3DBodyFrame,
    plot3DRotationDirection: stored.plot3DRotationDirection === 'body-to-world' || stored.plot3DRotationDirection === 'world-to-body'
      ? stored.plot3DRotationDirection
      : DEFAULT_APP_PREFERENCES.plot3DRotationDirection,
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
  applyTheme(resolveTheme(preferences.theme));
}

export function initializeAppPreferences() {
  applyVisualPreferences(loadAppPreferences());
}
