import type uPlot from 'uplot';
import { findNearestSortedSeriesPoint, findNearestUnsortedSeriesPoint, getSeriesArrays } from './data';
import { isIndexed, type PlotRuntime } from './runtime';
import type { CursorInfo, CursorSeriesValue, TooltipWidths } from './types';

export function readCursor(plot: uPlot, runtime: PlotRuntime, widths: TooltipWidths): CursorInfo | null {
  const hidden = new Set(runtime.input.config.hiddenChannelKeys);
  const data = runtime.data;
  const cursorLeft = plot.cursor.left;
  if (
    !data ||
    cursorLeft == null ||
    cursorLeft < 0 ||
    cursorLeft > plot.over.clientWidth
  ) {
    return null;
  }

  const faceted = Boolean(runtime.input.config.xAxisChannelKey) || isIndexed(runtime.input);
  const x = plot.posToVal(cursorLeft, 'x');
  const overRect = plot.over.getBoundingClientRect();
  const wrapper = runtime.wrapper;
  const wrapperRect = wrapper?.getBoundingClientRect();
  const overOffsetLeft = overRect.left - (wrapperRect?.left ?? 0);
  const overOffsetTop = overRect.top - (wrapperRect?.top ?? 0);

  const options = runtime.input.fields;
  const values: CursorSeriesValue[] = [];
  let nearestPointX = x;
  let nearestPointDistance = Infinity;
  options.forEach((field, seriesIndex) => {
    if (hidden.has(field.channelKey)) return;

    const [xs, ys] = getSeriesArrays(data, seriesIndex + 1, faceted);
    const point = faceted
      ? isIndexed(runtime.input)
        ? findNearestSortedSeriesPoint(xs, ys, x)
        : findNearestUnsortedSeriesPoint(xs, ys, x)
      : findNearestSortedSeriesPoint(xs, ys, x);
    if (!point) return;

    const markerLeft = plot.valToPos(point.x, 'x');
    const markerTop = plot.valToPos(point.value, 'y');
    if (
      !Number.isFinite(markerLeft) ||
      !Number.isFinite(markerTop) ||
      markerLeft < 0 ||
      markerLeft > plot.over.clientWidth ||
      markerTop < 0 ||
      markerTop > plot.over.clientHeight
    ) {
      return;
    }

    const pointDistance = Math.abs(point.x - x);
    if (pointDistance < nearestPointDistance) {
      nearestPointX = point.x;
      nearestPointDistance = pointDistance;
    }

    values.push({
      key: field.channelKey,
      label: field.displayName,
      unit: field.unit,
      color:
        runtime.theme.series[
        seriesIndex % runtime.theme.series.length
        ],
      value: point.value,
      markerLeft: overOffsetLeft + markerLeft,
      markerTop: overOffsetTop + markerTop,
      labelWidthCh: Math.max(4, Array.from(field.displayName).length + 1),
      valueWidthCh: widths.valuesByKey.get(field.channelKey) ?? 6,
    });
  });

  if (values.length === 0) {
    return null;
  }

  return {
    left: overOffsetLeft + cursorLeft,
    top:
      overOffsetTop + (plot.cursor.top ?? plot.over.clientHeight / 2),
    containerWidth: wrapper?.clientWidth ?? overRect.right,
    x: nearestPointX,
    timeWidthCh: widths.time,
    values,
  };
}
