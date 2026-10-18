import type uPlot from 'uplot';
import type { ChannelSampleMap, SampleSeries } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, TimelineMode } from '../../../models/plot';
import { alignTimeSeries, sampleWindow } from './sampleWindow';
import type { FacetedSeriesData } from './types';

export function getSeriesArrays(
  data: uPlot.AlignedData,
  seriesIndex: number,
  faceted: boolean,
): FacetedSeriesData {
  if (faceted) {
    return data[seriesIndex] as unknown as FacetedSeriesData;
  }

  return [
    data[0] as number[],
    data[seriesIndex] as (number | null)[],
  ];
}

export function getPrimaryXs(data: uPlot.AlignedData, faceted: boolean): number[] {
  if (!faceted) return data[0] as number[];

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    const xs = (data[seriesIndex] as unknown as FacetedSeriesData | undefined)?.[0];
    if (xs && xs.length > 0) return xs;
  }
  return [];
}

export function interpolateSeriesValue(
  xs: number[],
  ys: (number | null)[],
  x: number,
): number | null {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (xs[mid] < x) low = mid + 1;
    else high = mid;
  }

  let right = low;
  while (right < xs.length && ys[right] == null) {
    right += 1;
  }

  if (right < xs.length && !Number.isFinite(ys[right])) return null;
  if (right < xs.length && xs[right] === x) return ys[right];

  let left = Math.min(low - 1, xs.length - 1);
  while (left >= 0 && ys[left] == null) {
    left -= 1;
  }

  if (left < 0 || right >= xs.length || x < xs[left] || x > xs[right]) return null;
  if (!Number.isFinite(ys[left])) return null;
  if (xs[left] === xs[right]) return ys[left];

  const leftValue = ys[left];
  const rightValue = ys[right];
  if (leftValue == null || rightValue == null) return null;

  const ratio = (x - xs[left]) / (xs[right] - xs[left]);
  return leftValue + (rightValue - leftValue) * ratio;
}

export function findNearestSortedSeriesPoint(
  xs: number[],
  ys: (number | null)[],
  x: number,
): { x: number; value: number; } | null {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (xs[mid] < x) low = mid + 1;
    else high = mid;
  }

  let right = low;
  while (right < xs.length && (ys[right] == null || !Number.isFinite(ys[right]))) {
    right += 1;
  }

  let left = Math.min(low, xs.length - 1);
  if (left >= 0 && xs[left] > x) left -= 1;
  while (left >= 0 && (ys[left] == null || !Number.isFinite(ys[left]))) {
    left -= 1;
  }

  if (left < 0 || right >= xs.length) return null;

  const pointIndex = x - xs[left] <= xs[right] - x ? left : right;
  const value = ys[pointIndex];
  if (value == null || !Number.isFinite(value)) return null;

  return { x: xs[pointIndex], value };
}

export function findNearestUnsortedSeriesPoint(
  xs: number[],
  ys: (number | null)[],
  x: number,
): { x: number; value: number; } | null {
  let nearestIndex = -1;
  let nearestDistance = Infinity;

  for (let index = 0; index < xs.length; index += 1) {
    const value = ys[index];
    if (value == null || !Number.isFinite(value)) continue;

    const distance = Math.abs(xs[index] - x);
    if (distance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = distance;
    }
  }

  return nearestIndex < 0 ? null : { x: xs[nearestIndex], value: ys[nearestIndex]! };
}

export function computeYRange(
  data: uPlot.AlignedData,
  selectedKeys: string[],
  hiddenKeys: Set<string>,
  xMin: number,
  xMax: number,
  faceted: boolean,
  orderedX = !faceted,
): { min: number; max: number; } {
  let min = Infinity;
  let max = -Infinity;

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    if (hiddenKeys.has(selectedKeys[seriesIndex - 1])) continue;

    const [xs, ys] = getSeriesArrays(data, seriesIndex, faceted);
    if (orderedX) {
      const edgeValues = [
        interpolateSeriesValue(xs, ys, xMin),
        interpolateSeriesValue(xs, ys, xMax),
      ];
      for (const value of edgeValues) {
        if (value == null || !Number.isFinite(value)) continue;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }

    let first = 0;
    if (orderedX) {
      let end = xs.length;
      while (first < end) {
        const mid = (first + end) >>> 1;
        if (xs[mid] < xMin) first = mid + 1;
        else end = mid;
      }
    }
    for (let pointIndex = first; pointIndex < xs.length; pointIndex += 1) {
      if (orderedX && xs[pointIndex] > xMax) break;
      if (xs[pointIndex] < xMin || xs[pointIndex] > xMax) continue;
      const value = ys[pointIndex];
      if (value == null || Number.isNaN(value)) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  const pad = (max - min) * 0.1 || 1;
  return { min: min - pad, max: max + pad };
}

export function emptyPlotData(seriesCount: number, faceted: boolean): uPlot.AlignedData {
  if (faceted) {
    return [
      null,
      ...Array.from({ length: seriesCount }, () => [[], []]),
    ] as unknown as uPlot.AlignedData;
  }

  return [
    [0, 1],
    ...Array.from({ length: seriesCount }, () => [null, null]),
  ] as uPlot.AlignedData;
}

export function remapPlotData(
  data: uPlot.AlignedData,
  previousKeys: string[],
  nextKeys: string[],
  faceted: boolean,
): uPlot.AlignedData {
  const nextSeries = nextKeys.map((key) => {
    const previousIndex = previousKeys.indexOf(key);
    if (previousIndex >= 0) return data[previousIndex + 1];
    return faceted ? [[], []] : [];
  });

  return (faceted
    ? [null, ...nextSeries]
    : [data[0] ?? [], ...nextSeries]) as uPlot.AlignedData;
}

export function buildFacetedSeries(
  xSamples: SampleSeries,
  ySamples: SampleSeries,
): FacetedSeriesData {
  const xs: number[] = [];
  const ys: number[] = [];
  let yIndex = 0;
  const derivedX = xSamples.at(0)?.channelKey.startsWith('$derived/');
  const derivedY = ySamples.at(0)?.channelKey.startsWith('$derived/');

  for (const xSample of xSamples) {
    if (!Number.isFinite(xSample.value)) {
      if (derivedX) { xs.push(NaN); ys.push(NaN); }
      continue;
    }

    while (
      yIndex < ySamples.length &&
      ySamples.at(yIndex)!.timestampMs < xSample.timestampMs
    ) {
      yIndex += 1;
    }

    let yValue: number | null = null;
    const exact = ySamples.at(yIndex);
    if (exact?.timestampMs === xSample.timestampMs) {
      yValue = exact.value;
      yIndex += 1;
    } else {
      const left = yIndex > 0 ? ySamples.at(yIndex - 1) : undefined;
      const right = ySamples.at(yIndex);
      if (left && right) {
        const span = right.timestampMs - left.timestampMs;
        if (span > 0) {
          const ratio = (xSample.timestampMs - left.timestampMs) / span;
          yValue = left.value + (right.value - left.value) * ratio;
        }
      }
    }

    if (yValue == null || !Number.isFinite(yValue)) {
      if (derivedY) { xs.push(xSample.value); ys.push(NaN); }
      continue;
    }
    xs.push(xSample.value);
    ys.push(yValue);
  }

  return [xs, ys];
}

export function buildAlignedData(
  sampleMap: ChannelSampleMap,
  selectedKeys: string[],
  xAxisChannelKey: string,
  startedAtMs: number,
  mode: TimelineMode,
  range?: PlotAxisRange,
): uPlot.AlignedData | null {
  if (selectedKeys.length === 0) return null;

  const offset = mode === 'source-relative' ? 0 : startedAtMs;
  const timeRange = range && !xAxisChannelKey
    ? { min: range.min * 1000 + offset, max: range.max * 1000 + offset }
    : undefined;
  const visibleSamples = (channelKey: string) => sampleWindow(sampleMap[channelKey] ?? [], timeRange);

  if (xAxisChannelKey) {
    const xSamples = visibleSamples(xAxisChannelKey);
    if (xSamples.length === 0) return null;

    const series = selectedKeys.map((key) =>
      buildFacetedSeries(xSamples, visibleSamples(key)),
    );
    if (!series.some(([xs]) => xs.length > 0)) return null;

    return [null, ...series] as unknown as uPlot.AlignedData;
  }

  const aligned = alignTimeSeries(selectedKeys.map(visibleSamples), offset);
  return aligned[0].length ? aligned as uPlot.AlignedData : null;
}
