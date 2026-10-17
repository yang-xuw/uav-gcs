import type uPlot from 'uplot';
import type { PlotAxisRange } from '../../models/plot';
import type { SessionPlotPoint, SessionPlotQueryResponse, SessionPlotSeries } from '../../models/session';

export const INDEXED_PLOT_POINTS_PER_PIXEL = 4;
export const MIN_INDEXED_PLOT_TARGET_POINTS = 1_600;
export const MAX_INDEXED_PLOT_TARGET_POINTS = 50_000;

const seriesArrays = new WeakMap<SessionPlotPoint[], [number[], number[]]>();

function pointBound(points: SessionPlotPoint[], time: number, upper: boolean): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid].timestampUs < time || (upper && points[mid].timestampUs === time)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Exact loaded windows can serve narrower views without another disk/IPC round trip. */
export function reuseIndexedResponse(
  response: SessionPlotQueryResponse | null, keys: string[], range: PlotAxisRange | null,
): SessionPlotQueryResponse | null {
  if (!response || !keys.length) return null;
  const start = range ? Math.max(response.fullStartTimeUs, Math.floor(range.min * 1e6)) : response.fullStartTimeUs;
  const end = range ? Math.min(response.fullEndTimeUs, Math.ceil(range.max * 1e6)) : response.fullEndTimeUs;
  if (start > end || start < response.requestedStartTimeUs || end > response.requestedEndTimeUs) return null;
  const series: SessionPlotSeries[] = [];
  for (const key of keys) {
    const loaded = response.series.find(series => series.channelKey === key);
    if (!loaded?.exact) return null;
    series.push({
      ...loaded,
      visibleSampleCount: pointBound(loaded.points, end, true) - pointBound(loaded.points, start, false),
    });
  }
  return {
    ...response, requestedStartTimeUs: start, requestedEndTimeUs: end, series,
  };
}

export function indexedPlotTargetPoints(width: number): number {
  return Math.min(
    MAX_INDEXED_PLOT_TARGET_POINTS,
    Math.max(
      MIN_INDEXED_PLOT_TARGET_POINTS,
      Math.ceil(width * INDEXED_PLOT_POINTS_PER_PIXEL),
    ),
  );
}

export function buildIndexedTimeData(
  response: SessionPlotQueryResponse,
  channelKeys: string[],
): uPlot.AlignedData {
  const byChannel = new Map(response.series.map((series) => [series.channelKey, series]));
  return [
    null,
    ...channelKeys.map((channelKey) => {
      const points = byChannel.get(channelKey)?.points ?? [];
      let arrays = seriesArrays.get(points);
      if (arrays) return arrays;
      arrays = [
        points.map((point) => point.timestampUs / 1_000_000),
        points.map((point) => point.value),
      ];
      seriesArrays.set(points, arrays);
      return arrays;
    }),
  ] as unknown as uPlot.AlignedData;
}
