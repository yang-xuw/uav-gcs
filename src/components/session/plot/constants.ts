import type { PlotViewState } from '../../../models/plot';

export const FALLBACK_SERIES_COLORS = [
  '#22d3ee',
  '#f59e0b',
  '#34d399',
  '#a78bfa',
  '#f472b6',
  '#60a5fa',
];

export const PLOT_SERIES_COLOR_VARIABLES = [
  '--plot-series-1',
  '--plot-series-2',
  '--plot-series-3',
  '--plot-series-4',
  '--plot-series-5',
  '--plot-series-6',
];

export const PLOT_TARGET_FPS = 60;

export const PLOT_FRAME_INTERVAL_MS = 1000 / PLOT_TARGET_FPS;
/** Share of the main thread data-driven refreshes may use while data keeps changing. */
export const PLOT_REFRESH_MAX_BUSY_SHARE = 0.25;
/** Data unchanged this long is complete for now and refreshes without that limit. */
export const PLOT_DATA_SETTLE_MS = 100;

export const LIVE_WINDOW_S = 5;

export const MIN_CHART_HEIGHT = 120;

export const MIN_X_SPAN_S = 0.001;

export const MIN_VALUE_X_SPAN = 1e-9;

export const MIN_Y_SPAN = 1e-6;

export const Y_AXIS_SIZE = 56;

export const OVERLAY_GAP = 8;

export const DEFAULT_DECIMAL_PLACES = 3;

export const MAX_DECIMAL_PLACES = 9;

export const EMPTY_HIDDEN_CHANNEL_KEYS: string[] = [];

export const EMPTY_PLOT_VIEW_STATE: PlotViewState = {
  x: null,
  y: null,
  xManuallyAdjusted: false,
};

export const NUMERIC_AXIS_INCREMENTS = (() => {
  const increments: number[] = [];
  for (let exponent = -12; exponent <= 18; exponent += 1) {
    const magnitude = 10 ** exponent;
    increments.push(magnitude, 2 * magnitude, 5 * magnitude);
  }
  return increments;
})();

export const TIME_AXIS_INCREMENTS_S = NUMERIC_AXIS_INCREMENTS.filter(
  (increment) => increment >= 0.001,
);
