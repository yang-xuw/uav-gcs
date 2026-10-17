import { isTauri } from '@tauri-apps/api/core';
import type { SessionDeliveryStats } from '../models/resources';
import { useSessionStore } from '../store/useSessionStore';
import { sessionDeliveryStats } from './SessionBridge';

let pending: Promise<SessionDeliveryStats> | null = null;

export async function refreshMemoryBudget(requireGrowth = false): Promise<void> {
  if (!isTauri()) return;
  if (!pending) {
    pending = sessionDeliveryStats(useSessionStore.getState().cacheEstimatedBytes).then(stats => {
      if (!stats?.memory || stats.memory.totalBytes <= 0 || stats.memory.availableBytes > stats.memory.totalBytes
        || ![stats.cacheBudgetBytes, stats.memory.totalBytes, stats.memory.availableBytes, stats.memory.reserveBytes,
        stats.memory.dataBudgetBytes].every(value => Number.isFinite(value) && value >= 0)) {
        throw new Error('Could not read valid system memory information');
      }
      useSessionStore.setState(state => ({
        resourceStats: stats,
        // Data accepted while the IPC request was pending remains valid; the next batch must fit.
        cacheBudgetBytes: Math.max(state.cacheEstimatedBytes, stats.cacheBudgetBytes),
        memoryMonitorError: null,
      }));
      return stats;
    }).catch(error => {
      useSessionStore.setState({ memoryMonitorError: String(error) });
      throw error;
    }).finally(() => { pending = null; });
  }
  const stats = await pending;
  if (requireGrowth && stats.memory.availableBytes <= stats.memory.reserveBytes) {
    throw new Error(`Not enough available memory to load more data. System available: ${Math.round(stats.memory.availableBytes / 1048576)} MiB; reserved: ${Math.round(stats.memory.reserveBytes / 1048576)} MiB. Close other logs or applications and retry.`);
  }
}
