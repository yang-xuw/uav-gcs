import uPlot from 'uplot';
import type { PlotFieldOption } from '../../../models/plot';
import { readMonoFontFamily } from '../../../services/theme';
import { FALLBACK_SERIES_COLORS, PLOT_SERIES_COLOR_VARIABLES } from './constants';
import { visiblePoints } from './lineDetail';

/**
 * Canvas fallback for per-series data. NaN breaks a line; null spans it. Ordered X
 * draws the points `visiblePoints` selects for the view, as the WebGL renderer does.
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
        const visit = (index: number) => {
          const xValue = xValues[index];
          const yValue = yValues[index];
          if (!Number.isFinite(xValue) || yValue == null || !Number.isFinite(yValue)) {
            if (!series.spanGaps || Number.isNaN(yValue)) pathStarted = false;
            return;
          }

          const x = xToPosition(xValue, xScale, xDimension, xOffset);
          const y = yToPosition(yValue, yScale, yDimension, yOffset);
          if (pathStarted) {
            lineTo(stroke, x, y);
          } else {
            moveTo(stroke, x, y);
            pathStarted = true;
          }
        };

        if (orderedX && xScale.min != null && xScale.max != null) {
          const points = visiblePoints(xValues, yValues, xScale.min, xScale.max, xDimension, Boolean(series.spanGaps));
          points.forEach(visit);
        } else {
          for (let index = firstIndex; index <= lastIndex; index += 1) visit(index);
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
