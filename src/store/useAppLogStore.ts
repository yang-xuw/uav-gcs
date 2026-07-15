import { create } from 'zustand';
import type { AppLogLevel } from '../services/appPreferences';
import { useAppPreferencesStore } from './useAppPreferencesStore';

export interface AppLogEntry {
  id: string;
  timestampMs: number;
  level: AppLogLevel;
  scope: string;
  message: string;
}

interface AppLogState {
  entries: AppLogEntry[];
  append: (entry: Omit<AppLogEntry, 'id' | 'timestampMs'> & { timestampMs?: number }) => void;
  clear: () => void;
  trimToLimit: (limit: number) => void;
}

const LEVEL_RANK: Record<AppLogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export const useAppLogStore = create<AppLogState>((set) => ({
  entries: [],

  append: (entry) => {
    const { appLogLevel, appLogLimit } = useAppPreferencesStore.getState().preferences;
    if (LEVEL_RANK[entry.level] < LEVEL_RANK[appLogLevel]) return;

    set((state) => ({
      entries: [
        ...state.entries,
        {
          id: crypto.randomUUID(),
          timestampMs: entry.timestampMs ?? Date.now(),
          level: entry.level,
          scope: entry.scope,
          message: entry.message,
        },
      ].slice(-appLogLimit),
    }));
  },

  clear: () => set({ entries: [] }),

  trimToLimit: (limit) => set((state) => ({ entries: state.entries.slice(-limit) })),
}));

export function appendAppLog(entry: Omit<AppLogEntry, 'id' | 'timestampMs'> & { timestampMs?: number }) {
  useAppLogStore.getState().append(entry);
}
