import { create } from 'zustand';
import type { SessionRecoveryInfo } from '../services/SessionBridge';

interface RecoveryState {
  entries: SessionRecoveryInfo[];
  loading: boolean;
  setEntries: (entries: SessionRecoveryInfo[]) => void;
  setLoading: (loading: boolean) => void;
  removeEntry: (sessionId: string) => void;
}

export const useRecoveryStore = create<RecoveryState>((set) => ({
  entries: [],
  loading: true,
  setEntries: (entries) => set({ entries, loading: false }),
  setLoading: (loading) => set({ loading }),
  removeEntry: (sessionId) => set((state) => ({
    entries: state.entries.filter((entry) => entry.sessionId !== sessionId),
  })),
}));
