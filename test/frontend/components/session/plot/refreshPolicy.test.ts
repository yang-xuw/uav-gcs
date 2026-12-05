import { PLOT_DATA_SETTLE_MS, PLOT_FRAME_INTERVAL_MS } from '@src/components/session/plot/constants';
import { dataRefreshInterval } from '@src/components/session/plot/refreshPolicy';
import { expect, it } from 'vitest';

it('spaces expensive refreshes while data changes and catches up once it settles', () => {
  expect(dataRefreshInterval(2, 0)).toBe(PLOT_FRAME_INTERVAL_MS);
  // A 300 ms merge of a growing log may use a quarter of the main thread.
  expect(dataRefreshInterval(300, 5)).toBe(1200);
  expect(dataRefreshInterval(300, PLOT_DATA_SETTLE_MS - 1)).toBe(1200);
  // The last samples of a completed load appear without waiting for that spacing.
  expect(dataRefreshInterval(300, PLOT_DATA_SETTLE_MS)).toBe(PLOT_FRAME_INTERVAL_MS);
});
