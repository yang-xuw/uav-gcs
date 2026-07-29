import type uPlot from 'uplot';
import type { SessionPlotQueryResponse } from '../../services/SessionBridge';

export const INDEXED_PLOT_POINTS_PER_PIXEL = 4;
export const MIN_INDEXED_PLOT_TARGET_POINTS = 1_600;
export const MAX_INDEXED_PLOT_TARGET_POINTS = 50_000;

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
      return [
        points.map((point) => point.timestampUs / 1_000_000),
        points.map((point) => point.value),
      ];
    }),
  ] as unknown as uPlot.AlignedData;
}
