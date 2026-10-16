import type uPlot from 'uplot';
import { NUMERIC_AXIS_INCREMENTS, TIME_AXIS_INCREMENTS_S, Y_AXIS_SIZE } from './constants';
import { formatAxisTick } from './format';
import type { PlotViewport } from './PlotViewport';
import { isFaceted, isIndexed, type PlotRuntime } from './runtime';
import { createPlotSeriesOptions } from './theme';

export function createPlotOptions(runtime: PlotRuntime, viewport: PlotViewport, onCursor: (plot: uPlot) => void): uPlot.Options {
  const { input, theme: plotTheme } = runtime;
  const fields = input.fields;
  const faceted = isFaceted(input);
  const indexedTimeMode = isIndexed(input);
  const width = Math.max(360, Math.floor(runtime.wrapper.getBoundingClientRect().width - 2));
  return {
    mode: faceted ? 2 : 1,
    width,
    height: input.config.height,
    legend: { show: false },
    focus: { alpha: 1 },
    cursor: {
      x: true,
      y: true,
      // Keep invisible cursor-point elements alive. uPlot's dynamic
      // delSeries path assumes these elements exist even when native cursor
      // markers are disabled; zero-sized elements avoid that crash while
      // the custom overlay remains the only visible cursor UI.
      points: {
        show: () => {
          const point = document.createElement('div');
          point.style.display = 'none';
          return point;
        },
        size: 0,
        width: 0,
        stroke: 'transparent',
        fill: 'transparent',
      },
      drag: { x: false, y: false, dist: 5, setScale: false },
      ...(faceted ? { dataIdx: () => null } : {}),
    },
    select: { show: true, left: 0, top: 0, width: 0, height: 0 },
    hooks: {
      setCursor: [onCursor],
      setSelect: [viewport.onSelect],
      setScale: [viewport.onScale],
    },
    axes: [
      {
        stroke: plotTheme.axis,
        grid: { stroke: plotTheme.grid, width: 1 },
        ticks: { stroke: plotTheme.axis, width: 1, size: 3 },
        font: '10px monospace',
        size: 28,
        gap: 4,
        space: 72,
        incrs: () =>
          runtime.input.config.xAxisChannelKey
            ? NUMERIC_AXIS_INCREMENTS
            : TIME_AXIS_INCREMENTS_S,
        values: (_plot, ticks) =>
          ticks.map((value) =>
            formatAxisTick(
              value,
              runtime.input.config.xAxisChannelKey
                ? runtime.input.config.decimalPlaces
                : Math.max(3, runtime.input.config.decimalPlaces),
              runtime.input.config.xAxisChannelKey ? '' : 's',
            ),
          ),
      },
      {
        stroke: plotTheme.axis,
        grid: { stroke: plotTheme.grid, width: 1 },
        ticks: { stroke: plotTheme.axis, width: 1, size: 4 },
        font: '10px monospace',
        size: (_plot, values) => {
          const labels: unknown[] = Array.isArray(values) ? values : [];
          const longestLabel = labels.reduce<number>((maxLength, value) => {
            const label = typeof value === 'string' ? value : String(value ?? '');
            return Math.max(maxLength, Array.from(label).length);
          }, 0);
          const nextSize = Math.max(Y_AXIS_SIZE, Math.ceil(longestLabel * 6.1 + 16));
          runtime.wrapper?.style.setProperty('--plot-y-axis-size', `${nextSize}px`);
          return nextSize;
        },
        gap: 4,
        values: (_plot, ticks) =>
          ticks.map((value) => formatAxisTick(value, runtime.input.config.decimalPlaces)),
      },
    ],
    scales: {
      x: { time: false, auto: false },
      y: { auto: false },
    },
    series: [
      {},
      ...fields.map((field, index) =>
        createPlotSeriesOptions(field, index, plotTheme, faceted, indexedTimeMode),
      ),
    ],
  };
}
