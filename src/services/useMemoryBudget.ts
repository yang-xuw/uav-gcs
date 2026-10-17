import { isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { appendAppLog } from '../store/useAppLogStore';
import { refreshMemoryBudget } from './memoryBudget';

/** One app-level monitor, independent of the diagnostics panel's lifetime. */
export function useMemoryBudget() {
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastError: string | null = null;
    const poll = async () => {
      try {
        await refreshMemoryBudget();
        lastError = null;
      } catch (error) {
        const message = String(error);
        if (message !== lastError) appendAppLog({ level: 'warn', scope: 'memory', message });
        lastError = message;
      }
      if (!disposed) timer = setTimeout(() => { void poll(); }, 1000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);
}
