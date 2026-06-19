import { create } from 'zustand';

const MAX_APP_LOGS = 500;

export type AppLogLevel = 'debug' | 'info' | 'warn' | 'error';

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
}

export const useAppLogStore = create<AppLogState>((set) => ({
  entries: [],

  append: (entry) =>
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
      ].slice(-MAX_APP_LOGS),
    })),

  clear: () => set({ entries: [] }),
}));

export function appendAppLog(entry: Omit<AppLogEntry, 'id' | 'timestampMs'> & { timestampMs?: number }) {
  useAppLogStore.getState().append(entry);
}
