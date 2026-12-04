import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type AppTheme = 'dark' | 'light';

export const THEME_CHANGE_EVENT = 'uav-gcs-theme-change';

const FALLBACK_MONO_FONT = 'ui-monospace, Consolas, monospace';

/** Canvas and xterm cannot resolve CSS variables, so they read the shared `--mono` stack directly. */
export function readMonoFontFamily(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || FALLBACK_MONO_FONT;
}

export function applyTheme(theme: AppTheme) {
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;

  if (isTauri()) {
    void getCurrentWindow().setTheme(theme).catch(() => undefined);
  }

  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }));
}
