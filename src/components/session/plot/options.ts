import type uPlot from 'uplot';
import { NUMERIC_AXIS_INCREMENTS, TIME_AXIS_INCREMENTS_S, Y_AXIS_SIZE } from './constants';
import { formatAxisTick } from './format';
import { webglPlugin } from './gpu/webglPlugin';
import type { PlotViewport } from './PlotViewport';
import { hasOrderedX, type PlotRuntime } from './runtime';
import { createPlotSeriesOptions } from './theme';

export function createPlotOptions(runtime: PlotRuntime, viewport: PlotViewport, onCursor: (plot: uPlot) => void, onView = () => {}): uPlot.Options {
  const { input, theme: plotTheme } = runtime;
  const fields = input.fields;
  const orderedX = hasOrderedX(input);
  const width = Math.max(360, Math.floor(runtime.wrapper.getBoundingClientRect().width - 2));
  return {
    // Each series keeps its own X values, so charts never merge channels into shared rows.
    mode: 2,
    plugins: [webglPlugin(orderedX)],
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
      // readCursor finds each series' nearest point itself.
      dataIdx: () => null,
    },
    select: { show: true, left: 0, top: 0, width: 0, height: 0 },
    hooks: {
      setCursor: [onCursor],
      setSelect: [viewport.onSelect],
      setScale: [viewport.onScale, onView],
      setSize: [onView],
    },
    axes: [
      {
        stroke: plotTheme.axis,
        grid: { stroke: plotTheme.grid, width: 1 },
        ticks: { stroke: plotTheme.axis, width: 1, size: 3 },
        font: plotTheme.axisFont,
        size: 32,
        gap: 4,
        space: 72,
        incrs: () =>
          runtime.input.config.xAxisChannelKey
            ? NUMERIC_AXIS_INCREMENTS
            : TIME_AXIS_INCREMENTS_S,
        values: (_plot, ticks, _axis, _space, increment) =>
          ticks.map((value) =>
            formatAxisTick(
              value,
              increment,
              runtime.input.config.decimalPlaces,
              runtime.input.config.xAxisChannelKey ? '' : 's',
            ),
          ),
      },
      {
        stroke: plotTheme.axis,
        grid: { stroke: plotTheme.grid, width: 1 },
        ticks: { stroke: plotTheme.axis, width: 1, size: 4 },
        font: plotTheme.axisFont,
        size: (_plot, values) => {
          const labels: unknown[] = Array.isArray(values) ? values : [];
          const longestLabel = labels.reduce<number>((maxLength, value) => {
            const label = typeof value === 'string' ? value : String(value ?? '');
            return Math.max(maxLength, Array.from(label).length);
          }, 0);
          const nextSize = Math.max(Y_AXIS_SIZE, Math.ceil(longestLabel * 7.3 + 16));
          runtime.wrapper?.style.setProperty('--plot-y-axis-size', `${nextSize}px`);
          return nextSize;
        },
        gap: 4,
        values: (_plot, ticks, _axis, _space, increment) =>
          ticks.map((value) => formatAxisTick(value, increment, runtime.input.config.decimalPlaces)),
      },
    ],
    scales: {
      x: { time: false, auto: false },
      y: { auto: false },
    },
    series: [
      {},
      ...fields.map((field, index) =>
        createPlotSeriesOptions(field, index, plotTheme, orderedX),
      ),
    ],
  };
}
