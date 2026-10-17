import { create } from 'zustand';
import {
  applyVisualPreferences,
  DEFAULT_APP_PREFERENCES,
  loadAppPreferences,
  normalizeSidebarWidth,
  saveAppPreferences,
  type AppPreferences,
} from '../services/appPreferences';

interface AppPreferencesState {
  preferences: AppPreferences;
  updatePreferences: (patch: Partial<AppPreferences>) => void;
  resetPreferences: () => void;
}

function persistPreferences(preferences: AppPreferences) {
  saveAppPreferences(preferences);
  applyVisualPreferences(preferences);
}

export const useAppPreferencesStore = create<AppPreferencesState>((set) => ({
  preferences: loadAppPreferences(),

  updatePreferences: (patch) => {
    set((state) => {
      const preferences = { ...state.preferences, ...patch };
      preferences.sidebarWidth = normalizeSidebarWidth(preferences.sidebarWidth);
      persistPreferences(preferences);
      return { preferences };
    });
  },

  resetPreferences: () => {
    const preferences = { ...DEFAULT_APP_PREFERENCES };
    persistPreferences(preferences);
    set({ preferences });
  },
}));
