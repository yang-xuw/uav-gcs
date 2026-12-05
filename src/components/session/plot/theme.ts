import uPlot from 'uplot';
import type { PlotFieldOption } from '../../../models/plot';
import { readMonoFontFamily } from '../../../services/theme';
import { FALLBACK_SERIES_COLORS, PLOT_SERIES_COLOR_VARIABLES } from './constants';

function lowerBound(values: ArrayLike<number>, value: number, upper: boolean): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] < value || (upper && values[mid] === value)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Canvas fallback for per-series data. NaN breaks a line; null spans it. Ordered X
 * draws only the visible window and one neighbour on each side.
 */
export function xyPathBuilder(orderedX: boolean): uPlot.Series.PathBuilder {
  return (plot, seriesIndex, firstIndex, lastIndex) =>
    uPlot.orient(
      plot,
      seriesIndex,
      (
        series,
        xValues,
        yValues,
        xScale,
        yScale,
        xToPosition,
        yToPosition,
        xOffset,
        yOffset,
        xDimension,
        yDimension,
        moveTo,
        lineTo,
      ) => {
        const stroke = new Path2D();
        let pathStarted = false;
        let first = firstIndex;
        let last = lastIndex;
        if (orderedX && xScale.min != null && xScale.max != null) {
          first = Math.max(first, lowerBound(xValues, xScale.min, false) - 1);
          last = Math.min(last, lowerBound(xValues, xScale.max, true));
        }

        for (let index = first; index <= last; index += 1) {
          const xValue = xValues[index];
          const yValue = yValues[index];
          if (!Number.isFinite(xValue) || yValue == null || !Number.isFinite(yValue)) {
            if (!series.spanGaps || Number.isNaN(yValue)) pathStarted = false;
            continue;
          }

          const x = xToPosition(xValue, xScale, xDimension, xOffset);
          const y = yToPosition(yValue, yScale, yDimension, yOffset);
          if (pathStarted) {
            lineTo(stroke, x, y);
          } else {
            moveTo(stroke, x, y);
            pathStarted = true;
          }
        }

        return {
          stroke,
          fill: null,
          clip: null,
          band: null,
          gaps: [],
          flags: 0,
        };
      },
    );
}

export function readPlotTheme() {
  const styles = getComputedStyle(document.documentElement);
  return {
    axisFont: `12px ${readMonoFontFamily()}`,
    axis: styles.getPropertyValue('--plot-axis').trim() || '#475569',
    grid: styles.getPropertyValue('--plot-grid').trim() || '#1e293b',
    series: PLOT_SERIES_COLOR_VARIABLES.map(
      (variable, index) =>
        styles.getPropertyValue(variable).trim() || FALLBACK_SERIES_COLORS[index],
    ),
  };
}

export function createPlotSeriesOptions(
  field: PlotFieldOption,
  index: number,
  plotTheme: ReturnType<typeof readPlotTheme>,
  orderedX: boolean,
): uPlot.Series {
  return {
    label: field.displayName,
    stroke: plotTheme.series[index % plotTheme.series.length],
    width: 1.6,
    points: { show: false },
    spanGaps: true,
    paths: xyPathBuilder(orderedX),
    facets: [
      { scale: 'x', auto: false, sorted: orderedX ? 1 as const : 0 as const },
      { scale: 'y', auto: false, sorted: 0 as const },
    ],
  };
}
