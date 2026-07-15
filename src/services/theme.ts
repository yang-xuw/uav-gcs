import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type AppTheme = 'dark' | 'light';

export const THEME_CHANGE_EVENT = 'uav-gcs-theme-change';

export function applyTheme(theme: AppTheme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;

  if (isTauri()) {
    void getCurrentWindow().setTheme(theme).catch(() => undefined);
  }

  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }));
}
