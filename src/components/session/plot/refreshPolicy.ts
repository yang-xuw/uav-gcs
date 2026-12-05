import { PLOT_DATA_SETTLE_MS, PLOT_FRAME_INTERVAL_MS, PLOT_REFRESH_MAX_BUSY_SHARE } from './constants';

/**
 * Minimum time between the starts of data-driven chart refreshes. While data keeps
 * changing, a refresh may use at most PLOT_REFRESH_MAX_BUSY_SHARE of the main thread,
 * so a large retained history refreshes less often instead of delaying event delivery.
 * Settled data refreshes at the normal frame rate.
 */
export function dataRefreshInterval(refreshCostMs: number, sinceDataChangeMs: number): number {
  if (sinceDataChangeMs >= PLOT_DATA_SETTLE_MS) return PLOT_FRAME_INTERVAL_MS;
  return Math.max(PLOT_FRAME_INTERVAL_MS, refreshCostMs / PLOT_REFRESH_MAX_BUSY_SHARE);
}
