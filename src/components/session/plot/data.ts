import type uPlot from 'uplot';
import { ChannelSampleBuffer, type ChannelSampleMap, type SampleSeries } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange, TimelineMode } from '../../../models/plot';
import { boundedSampleWindow, sampleWindow } from './sampleWindow';
import type { FacetedSeriesData } from './types';

/** One `[xs, ys]` pair per series (uPlot mode 2). */
export function getSeriesArrays(data: uPlot.AlignedData, seriesIndex: number): FacetedSeriesData {
  return data[seriesIndex] as unknown as FacetedSeriesData;
}

export function getPrimaryXs(data: uPlot.AlignedData): number[] {
  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    const xs = getSeriesArrays(data, seriesIndex)?.[0];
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

const BLOCK_SIZE = 1024;
interface ValueBlocks { min: Float64Array; max: Float64Array; }
const valueBlocksCache = new WeakMap<readonly (number | null)[], ValueBlocks>();

/** Minimum and maximum of each block of a plotted array, built once per array. */
function valueBlocks(values: readonly (number | null)[]): ValueBlocks {
  const cached = valueBlocksCache.get(values);
  if (cached) return cached;
  const count = Math.ceil(values.length / BLOCK_SIZE);
  const blocks = { min: new Float64Array(count), max: new Float64Array(count) };
  for (let block = 0; block < count; block += 1) {
    let min = Infinity;
    let max = -Infinity;
    const end = Math.min(values.length, (block + 1) * BLOCK_SIZE);
    for (let index = block * BLOCK_SIZE; index < end; index += 1) {
      const value = values[index];
      if (value == null || Number.isNaN(value)) continue;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    blocks.min[block] = min;
    blocks.max[block] = max;
  }
  valueBlocksCache.set(values, blocks);
  return blocks;
}

/**
 * Widens `extent` by the values at indices `first` to `last` (exclusive), ignoring null
 * and NaN. Long ranges read whole blocks from a cached index, so zooming and panning a
 * large retained history stay proportional to its block count, not its sample count.
 */
function widenExtent(values: readonly (number | null)[], first: number, last: number, extent: { min: number; max: number; }) {
  const blocks = last - first > 2 * BLOCK_SIZE ? valueBlocks(values) : null;
  let index = first;
  while (index < last) {
    if (blocks && index % BLOCK_SIZE === 0 && index + BLOCK_SIZE <= last) {
      const block = index / BLOCK_SIZE;
      if (blocks.min[block] < extent.min) extent.min = blocks.min[block];
      if (blocks.max[block] > extent.max) extent.max = blocks.max[block];
      index += BLOCK_SIZE;
      continue;
    }
    const value = values[index++];
    if (value == null || Number.isNaN(value)) continue;
    if (value < extent.min) extent.min = value;
    if (value > extent.max) extent.max = value;
  }
}

/** The finite minimum and maximum of a whole plotted array, or null if it has none. */
export function arrayExtent(values: readonly (number | null)[]): { min: number; max: number; } | null {
  const extent = { min: Infinity, max: -Infinity };
  widenExtent(values, 0, values.length, extent);
  return extent.min <= extent.max ? extent : null;
}

function lowerBound(xs: readonly number[], value: number, upper = false): number {
  let low = 0;
  let high = xs.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (xs[mid] < value || (upper && xs[mid] === value)) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function computeYRange(
  data: uPlot.AlignedData,
  selectedKeys: string[],
  hiddenKeys: Set<string>,
  xMin: number,
  xMax: number,
  orderedX: boolean,
): { min: number; max: number; } {
  const extent = { min: Infinity, max: -Infinity };

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    if (hiddenKeys.has(selectedKeys[seriesIndex - 1])) continue;

    const [xs, ys] = getSeriesArrays(data, seriesIndex);
    if (orderedX) {
      for (const value of [interpolateSeriesValue(xs, ys, xMin), interpolateSeriesValue(xs, ys, xMax)]) {
        if (value == null || !Number.isFinite(value)) continue;
        extent.min = Math.min(extent.min, value);
        extent.max = Math.max(extent.max, value);
      }
      widenExtent(ys, lowerBound(xs, xMin), lowerBound(xs, xMax, true), extent);
      continue;
    }
    for (let pointIndex = 0; pointIndex < xs.length; pointIndex += 1) {
      if (xs[pointIndex] < xMin || xs[pointIndex] > xMax) continue;
      const value = ys[pointIndex];
      if (value == null || Number.isNaN(value)) continue;
      extent.min = Math.min(extent.min, value);
      extent.max = Math.max(extent.max, value);
    }
  }

  const { min, max } = extent;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  const pad = (max - min) * 0.1 || 1;
  return { min: min - pad, max: max + pad };
}

export function emptyPlotData(seriesCount: number): uPlot.AlignedData {
  return [
    null,
    ...Array.from({ length: seriesCount }, () => [[], []]),
  ] as unknown as uPlot.AlignedData;
}

export function remapPlotData(
  data: uPlot.AlignedData,
  previousKeys: string[],
  nextKeys: string[],
): uPlot.AlignedData {
  const nextSeries = nextKeys.map((key) => {
    const previousIndex = previousKeys.indexOf(key);
    return previousIndex >= 0 ? data[previousIndex + 1] : [[], []];
  });
  return [null, ...nextSeries] as unknown as uPlot.AlignedData;
}

type Reader = (index: number) => number;

function sampleReaders(samples: SampleSeries): [time: Reader, value: Reader] {
  if (samples instanceof ChannelSampleBuffer) return [index => samples.timeAt(index), index => samples.valueAt(index)];
  return [index => samples[index].timestampMs, index => samples[index].value];
}

/** Y interpolated at each X sample's time, inside the Y source range only. */
export function buildFacetedSeries(
  xSamples: SampleSeries,
  ySamples: SampleSeries,
): FacetedSeriesData {
  const xs: number[] = [];
  const ys: number[] = [];
  const [xTime, xValue] = sampleReaders(xSamples);
  const [yTime, yValueAt] = sampleReaders(ySamples);
  const yCount = ySamples.length;
  let yIndex = 0;
  const derivedX = xSamples.at(0)?.channelKey.startsWith('$derived/');
  const derivedY = ySamples.at(0)?.channelKey.startsWith('$derived/');

  for (let xIndex = 0; xIndex < xSamples.length; xIndex += 1) {
    const x = xValue(xIndex);
    const time = xTime(xIndex);
    if (!Number.isFinite(x)) {
      if (derivedX) { xs.push(NaN); ys.push(NaN); }
      continue;
    }

    while (yIndex < yCount && yTime(yIndex) < time) yIndex += 1;

    let yValue: number | null = null;
    if (yIndex < yCount && yTime(yIndex) === time) {
      yValue = yValueAt(yIndex);
      yIndex += 1;
    } else if (yIndex > 0 && yIndex < yCount) {
      const leftTime = yTime(yIndex - 1);
      const span = yTime(yIndex) - leftTime;
      if (span > 0) {
        const left = yValueAt(yIndex - 1);
        yValue = left + (yValueAt(yIndex) - left) * ((time - leftTime) / span);
      }
    }

    if (yValue == null || !Number.isFinite(yValue)) {
      if (derivedY) { xs.push(x); ys.push(NaN); }
      continue;
    }
    xs.push(x);
    ys.push(yValue);
  }

  return [xs, ys];
}

/** One time series, in seconds from `offset`. Non-finite values become NaN gaps. */
function timeSeries(window: SampleSeries, offset: number): FacetedSeriesData {
  const count = window.length;
  // Pre-sized all-number arrays store unboxed doubles.
  const xs = new Array<number>(count).fill(0);
  const ys = new Array<number>(count).fill(0);
  const buffer = window instanceof ChannelSampleBuffer ? window : null;
  const samples = buffer ? null : window as Exclude<SampleSeries, ChannelSampleBuffer>;
  for (let index = 0; index < count; index += 1) {
    const time = buffer ? buffer.timeAt(index) : samples![index].timestampMs;
    const value = buffer ? buffer.valueAt(index) : samples![index].value;
    xs[index] = (time - offset) / 1000;
    ys[index] = Number.isFinite(value) ? value : NaN;
  }
  return [xs, ys];
}

interface CachedSeries {
  source: SampleSeries;
  xSource: SampleSeries | null;
  offset: number;
  /** Source-time window the arrays cover; infinite where they reach the end of the history. */
  min: number;
  max: number;
  data: FacetedSeriesData;
}

/**
 * One chart's series arrays. Each keeps its own X values, so channels sampled at
 * different times need no merged rows or null alignment holes, and every source
 * sample is kept, including repeated timestamps. Arrays are reused while their source
 * history is unchanged and their window covers the requested one: adding a field,
 * zooming inside a loaded window or refreshing without new samples rebuilds nothing
 * else, and the WebGL renderer keeps the unchanged arrays' buffers.
 */
export class PlotSeriesCache {
  private entries = new Map<string, CachedSeries>();

  build(
    sampleMap: ChannelSampleMap,
    selectedKeys: string[],
    xAxisChannelKey: string,
    startedAtMs: number,
    mode: TimelineMode,
    range?: PlotAxisRange,
  ): uPlot.AlignedData | null {
    for (const key of this.entries.keys()) if (!selectedKeys.includes(key)) this.entries.delete(key);
    if (selectedKeys.length === 0) return null;

    let series: FacetedSeriesData[];
    if (xAxisChannelKey) {
      const xSource = sampleMap[xAxisChannelKey] ?? [];
      if (xSource.length === 0) return null;
      series = selectedKeys.map(key => {
        const source = sampleMap[key] ?? [];
        const cached = this.entries.get(key);
        if (cached?.source === source && cached.xSource === xSource) return cached.data;
        const data = buildFacetedSeries(sampleWindow(xSource), sampleWindow(source));
        this.entries.set(key, { source, xSource, offset: 0, min: -Infinity, max: Infinity, data });
        return data;
      });
    } else {
      const offset = mode === 'source-relative' ? 0 : startedAtMs;
      const timeRange = range ? { min: range.min * 1000 + offset, max: range.max * 1000 + offset } : undefined;
      const min = timeRange?.min ?? -Infinity;
      const max = timeRange?.max ?? Infinity;
      series = selectedKeys.map(key => {
        const source = sampleMap[key] ?? [];
        const cached = this.entries.get(key);
        if (cached?.source === source && cached.xSource === null && cached.offset === offset
          && cached.min <= min && cached.max >= max) return cached.data;
        const window = boundedSampleWindow(source, timeRange);
        const data = timeSeries(window.samples, offset);
        this.entries.set(key, {
          source, xSource: null, offset, data,
          min: window.atStart ? -Infinity : min,
          max: window.atEnd ? Infinity : max,
        });
        return data;
      });
    }
    if (!series.some(([xs]) => xs.length > 0)) return null;
    return [null, ...series] as unknown as uPlot.AlignedData;
  }

  clear(): void {
    this.entries.clear();
  }
}
