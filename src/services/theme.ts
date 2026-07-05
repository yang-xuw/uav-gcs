import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type AppTheme = 'dark' | 'light';

export const THEME_CHANGE_EVENT = 'uav-gcs-theme-change';

const STORAGE_KEY = 'uav-gcs-theme';

export function getStoredTheme(): AppTheme {
  const storedTheme = window.localStorage.getItem(STORAGE_KEY);
  return storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : 'dark';
}

export function applyTheme(theme: AppTheme, persist = true) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;

  if (isTauri()) {
    void getCurrentWindow().setTheme(theme).catch(() => undefined);
  }

  if (persist) {
    window.localStorage.setItem(STORAGE_KEY, theme);
  }

  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }));
}

export function initializeTheme() {
  const theme = getStoredTheme();
  applyTheme(theme, false);
  return theme;
}
