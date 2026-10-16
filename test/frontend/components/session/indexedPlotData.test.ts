import { describe, expect, it } from 'vitest';
import {
  buildIndexedTimeData,
  indexedPlotTargetPoints,
  MAX_INDEXED_PLOT_TARGET_POINTS,
  MIN_INDEXED_PLOT_TARGET_POINTS,
} from '@src/components/session/indexedPlotData';

describe('indexed HLOG plot data', () => {
  it('keeps independent microsecond timestamps without millisecond deduplication', () => {
    const data = buildIndexedTimeData({
      fullStartTimeUs: 1_000_000,
      fullEndTimeUs: 1_000_625,
      requestedStartTimeUs: 1_000_000,
      requestedEndTimeUs: 1_000_625,
      series: [{
        channelKey: 'hlog.accel.xyz.1',
        totalSampleCount: 2,
        visibleSampleCount: 2,
        returnedSampleCount: 2,
        exact: true,
        points: [
          { timestampUs: 1_000_000, value: 1 },
          { timestampUs: 1_000_625, value: 2 },
        ],
      }],
    }, ['hlog.accel.xyz.1']);

    expect(data[1]).toEqual([[1, 1.000625], [1, 2]]);
  });

  it('scales the query budget with canvas width and clamps extremes', () => {
    expect(indexedPlotTargetPoints(1)).toBe(MIN_INDEXED_PLOT_TARGET_POINTS);
    expect(indexedPlotTargetPoints(1_000)).toBe(4_000);
    expect(indexedPlotTargetPoints(100_000)).toBe(MAX_INDEXED_PLOT_TARGET_POINTS);
  });
});
