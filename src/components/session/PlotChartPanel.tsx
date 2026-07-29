import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Move, Pause, Play, Trash2, X, ZoomIn } from 'lucide-react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import {
  querySessionPlotData,
  type ChannelSample,
  type SessionPlotQueryResponse,
} from '../../services/SessionBridge';
import { THEME_CHANGE_EVENT } from '../../services/theme';
import {
  MAX_SAMPLES_PER_CHANNEL,
  MIN_SAMPLES_PER_CHANNEL,
  normalizeChannelSampleLimit,
} from '../../store/useSessionStore';
import {
  buildIndexedTimeData,
  indexedPlotTargetPoints,
} from './indexedPlotData';

export type DragMode = 'pan' | 'zoom';
export type YMode = 'auto' | 'fixed';
export type TimelineMode = 'runtime-relative' | 'source-relative';

export interface PlotAxisRange {
  min: number;
  max: number;
}

export interface PlotViewState {
  x: PlotAxisRange | null;
  y: PlotAxisRange | null;
  xManuallyAdjusted: boolean;
}

export interface PlotFieldOption {
  channelKey: string;
  fieldKey: string;
  displayName: string;
  unit?: string;
}

export interface PlotMessageOption {
  messageName: string;
  displayName: string;
  fields: PlotFieldOption[];
}

export interface PlotChartConfig {
  id: string;
  title?: string;
  selectedMessageName: string;
  selectedChannelKeys: string[];
  seriesLabels?: Record<string, string>;
  xAxisChannelKey: string;
  height: number;
  paused: boolean;
  dragMode: DragMode;
  yMode: YMode;
  fixedYRange: PlotAxisRange | null;
  decimalPlaces: number;
  hiddenChannelKeys: string[];
  viewState: PlotViewState;
}

interface Props {
  sessionId: string;
  config: PlotChartConfig;
  messageOptions: PlotMessageOption[];
  sampleMap: Record<string, ChannelSample[]>;
  maxDataPoints: number;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  indexedHlog: boolean;
  onConfigChange: (next: PlotChartConfig) => void;
  onRemove: () => void;
  onMaxDataPointsChange: (maxSamples: number) => void;
  clearEpoch: number;
}

interface CursorSeriesValue {
  key: string;
  label: string;
  unit?: string;
  value: number | null;
  color: string;
  markerLeft: number;
  markerTop: number;
  labelWidthCh: number;
  valueWidthCh: number;
}

interface CursorInfo {
  left: number;
  top: number;
  containerWidth: number;
  x: number;
  timeWidthCh: number;
  values: CursorSeriesValue[];
}

interface TooltipWidths {
  time: number;
  valuesByKey: Map<string, number>;
}

type FacetedSeriesData = [xValues: number[], yValues: (number | null)[]];

const unorderedXYPathBuilder: uPlot.Series.PathBuilder = (
  plot,
  seriesIndex,
  firstIndex,
  lastIndex,
) =>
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

      for (let index = firstIndex; index <= lastIndex; index += 1) {
        const xValue = xValues[index];
        const yValue = yValues[index];
        if (!Number.isFinite(xValue) || yValue == null || !Number.isFinite(yValue)) {
          if (!series.spanGaps) pathStarted = false;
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

const FALLBACK_SERIES_COLORS = [
  '#22d3ee',
  '#f59e0b',
  '#34d399',
  '#a78bfa',
  '#f472b6',
  '#60a5fa',
];
const PLOT_SERIES_COLOR_VARIABLES = [
  '--plot-series-1',
  '--plot-series-2',
  '--plot-series-3',
  '--plot-series-4',
  '--plot-series-5',
  '--plot-series-6',
];
const PLOT_TARGET_FPS = 60;
const PLOT_FRAME_INTERVAL_MS = 1000 / PLOT_TARGET_FPS;
const INDEXED_PLOT_QUERY_DEBOUNCE_MS = 50;
const LIVE_WINDOW_S = 5;
const MIN_CHART_HEIGHT = 120;
const MIN_X_SPAN_S = 0.001;
const MIN_VALUE_X_SPAN = 1e-9;
const MIN_Y_SPAN = 1e-6;
const Y_AXIS_SIZE = 56;
const OVERLAY_GAP = 8;
const DEFAULT_DECIMAL_PLACES = 3;
const MAX_DECIMAL_PLACES = 9;
const EMPTY_HIDDEN_CHANNEL_KEYS: string[] = [];
const EMPTY_PLOT_VIEW_STATE: PlotViewState = {
  x: null,
  y: null,
  xManuallyAdjusted: false,
};
const NUMERIC_AXIS_INCREMENTS = (() => {
  const increments: number[] = [];
  for (let exponent = -12; exponent <= 18; exponent += 1) {
    const magnitude = 10 ** exponent;
    increments.push(magnitude, 2 * magnitude, 5 * magnitude);
  }
  return increments;
})();
const TIME_AXIS_INCREMENTS_S = NUMERIC_AXIS_INCREMENTS.filter(
  (increment) => increment >= 0.001,
);

function readPlotTheme() {
  const styles = getComputedStyle(document.documentElement);
  return {
    axis: styles.getPropertyValue('--plot-axis').trim() || '#475569',
    grid: styles.getPropertyValue('--plot-grid').trim() || '#1e293b',
    series: PLOT_SERIES_COLOR_VARIABLES.map(
      (variable, index) =>
        styles.getPropertyValue(variable).trim() || FALLBACK_SERIES_COLORS[index],
    ),
  };
}

function createPlotSeriesOptions(
  field: PlotFieldOption,
  index: number,
  plotTheme: ReturnType<typeof readPlotTheme>,
  faceted: boolean,
  indexedTimeMode: boolean,
): uPlot.Series {
  return {
    label: field.displayName,
    stroke: plotTheme.series[index % plotTheme.series.length],
    width: 1.6,
    points: { show: false },
    spanGaps: true,
    ...(faceted
      ? {
          ...(indexedTimeMode ? {} : { paths: unorderedXYPathBuilder }),
          facets: [
            { scale: 'x', auto: false, sorted: indexedTimeMode ? 1 as const : 0 as const },
            { scale: 'y', auto: false, sorted: 0 as const },
          ],
        }
      : {}),
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function cloneRange(range: PlotAxisRange | null | undefined): PlotAxisRange | null {
  return range ? { min: range.min, max: range.max } : null;
}

function rangesEqual(
  left: PlotAxisRange | null | undefined,
  right: PlotAxisRange | null | undefined,
) {
  if (!left || !right) return !left && !right;
  return left.min === right.min && left.max === right.max;
}

function viewStatesEqual(left: PlotViewState, right: PlotViewState) {
  return (
    rangesEqual(left.x, right.x) &&
    rangesEqual(left.y, right.y) &&
    left.xManuallyAdjusted === right.xManuallyAdjusted
  );
}

function toRelSec(tsMs: number, startedAtMs: number, mode: TimelineMode): number {
  if (mode === 'source-relative') return tsMs / 1000;
  return (tsMs - startedAtMs) / 1000;
}

function normalizeDecimalPlaces(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_DECIMAL_PLACES;
  return clamp(Math.trunc(value ?? DEFAULT_DECIMAL_PLACES), 0, MAX_DECIMAL_PLACES);
}

function toPlainDecimal(value: number): string {
  const text = String(value);
  if (!/[eE]/.test(text)) return text;

  const [coefficient, exponentText] = text.toLowerCase().split('e');
  const exponent = Number(exponentText);
  const negative = coefficient.startsWith('-');
  const unsigned = negative ? coefficient.slice(1) : coefficient;
  const [integerPart, fractionPart = ''] = unsigned.split('.');
  const digits = `${integerPart}${fractionPart}`;
  const decimalIndex = integerPart.length + exponent;

  let expanded: string;
  if (decimalIndex <= 0) {
    expanded = `0.${'0'.repeat(-decimalIndex)}${digits}`;
  } else if (decimalIndex >= digits.length) {
    expanded = `${digits}${'0'.repeat(decimalIndex - digits.length)}`;
  } else {
    expanded = `${digits.slice(0, decimalIndex)}.${digits.slice(decimalIndex)}`;
  }

  return negative ? `-${expanded}` : expanded;
}

function formatFixedNumber(value: number, decimalPlaces: number): string {
  const places = normalizeDecimalPlaces(decimalPlaces);
  let text: string;

  if (Math.abs(value) < 1e21) {
    text = value.toFixed(places);
  } else {
    const [integerPart, fractionPart = ''] = toPlainDecimal(value).split('.');
    text = places === 0
      ? integerPart
      : `${integerPart}.${fractionPart.padEnd(places, '0').slice(0, places)}`;
  }

  if (Number(text) !== 0) return text;
  return places === 0 ? '0' : `0.${'0'.repeat(places)}`;
}

function formatAxisTick(value: number, decimalPlaces: number, suffix = '') {
  return `${formatFixedNumber(value, decimalPlaces)}${suffix}`;
}

function fmtNumber(value: number | null, decimalPlaces: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatFixedNumber(value, decimalPlaces);
}

function reservedNumberWidth(value: number, decimalPlaces: number): number {
  return 1 + formatFixedNumber(Math.abs(value), decimalPlaces).length;
}

function computeTooltipWidths(
  data: uPlot.AlignedData,
  fields: PlotFieldOption[],
  decimalPlaces: number,
  faceted: boolean,
): TooltipWidths {
  let time = 3;
  const valuesByKey = new Map<string, number>();

  fields.forEach((field, fieldIndex) => {
    const [xs, values] = getSeriesArrays(data, fieldIndex + 1, faceted);
    let maxAbsX = 0;
    let maxAbsValue = 0;

    for (const x of xs) {
      if (Number.isFinite(x)) maxAbsX = Math.max(maxAbsX, Math.abs(x));
    }
    for (const value of values) {
      if (value != null && Number.isFinite(value)) {
        maxAbsValue = Math.max(maxAbsValue, Math.abs(value));
      }
    }

    time = Math.max(time, reservedNumberWidth(maxAbsX, decimalPlaces) + 3);
    const width = Math.max(
      1 + (field.unit?.length ?? 0),
      reservedNumberWidth(maxAbsValue, decimalPlaces) + (field.unit?.length ?? 0),
    );
    valuesByKey.set(field.channelKey, width);
  });

  return { time, valuesByKey };
}

function getSeriesArrays(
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

function getPrimaryXs(data: uPlot.AlignedData, faceted: boolean): number[] {
  if (!faceted) return data[0] as number[];

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    const xs = (data[seriesIndex] as unknown as FacetedSeriesData | undefined)?.[0];
    if (xs && xs.length > 0) return xs;
  }
  return [];
}

function interpolateSeriesValue(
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
  while (right < xs.length && (ys[right] == null || !Number.isFinite(ys[right]))) {
    right += 1;
  }

  if (right < xs.length && xs[right] === x) return ys[right];

  let left = Math.min(low - 1, xs.length - 1);
  while (left >= 0 && (ys[left] == null || !Number.isFinite(ys[left]))) {
    left -= 1;
  }

  if (left < 0 || right >= xs.length || x < xs[left] || x > xs[right]) return null;
  if (xs[left] === xs[right]) return ys[left];

  const leftValue = ys[left];
  const rightValue = ys[right];
  if (leftValue == null || rightValue == null) return null;

  const ratio = (x - xs[left]) / (xs[right] - xs[left]);
  return leftValue + (rightValue - leftValue) * ratio;
}

function findNearestSortedSeriesPoint(
  xs: number[],
  ys: (number | null)[],
  x: number,
): { x: number; value: number } | null {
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

function findNearestUnsortedSeriesPoint(
  xs: number[],
  ys: (number | null)[],
  x: number,
): { x: number; value: number } | null {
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

function computeYRange(
  data: uPlot.AlignedData,
  selectedKeys: string[],
  hiddenKeys: Set<string>,
  xMin: number,
  xMax: number,
  faceted: boolean,
): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    if (hiddenKeys.has(selectedKeys[seriesIndex - 1])) continue;

    const [xs, ys] = getSeriesArrays(data, seriesIndex, faceted);
    if (!faceted) {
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

    for (let pointIndex = 0; pointIndex < xs.length; pointIndex += 1) {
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

function emptyPlotData(seriesCount: number, faceted: boolean): uPlot.AlignedData {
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

function remapPlotData(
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

function buildFacetedSeries(
  xSamples: ChannelSample[],
  ySamples: ChannelSample[],
): FacetedSeriesData {
  const xs: number[] = [];
  const ys: number[] = [];
  let yIndex = 0;

  for (const xSample of xSamples) {
    if (!Number.isFinite(xSample.value)) continue;

    while (
      yIndex < ySamples.length &&
      ySamples[yIndex].timestampMs < xSample.timestampMs
    ) {
      yIndex += 1;
    }

    let yValue: number | null = null;
    const exact = ySamples[yIndex];
    if (exact?.timestampMs === xSample.timestampMs) {
      yValue = exact.value;
      yIndex += 1;
    } else {
      const left = ySamples[yIndex - 1];
      const right = ySamples[yIndex];
      if (left && right) {
        const span = right.timestampMs - left.timestampMs;
        if (span > 0) {
          const ratio = (xSample.timestampMs - left.timestampMs) / span;
          yValue = left.value + (right.value - left.value) * ratio;
        }
      }
    }

    if (yValue == null || !Number.isFinite(yValue)) continue;
    xs.push(xSample.value);
    ys.push(yValue);
  }

  return [xs, ys];
}

function buildAlignedData(
  sampleMap: Record<string, ChannelSample[]>,
  selectedKeys: string[],
  xAxisChannelKey: string,
  maxDataPoints: number,
  startedAtMs: number,
  mode: TimelineMode,
): uPlot.AlignedData | null {
  if (selectedKeys.length === 0) return null;

  const recentSamples = (channelKey: string) => {
    const samples = sampleMap[channelKey] ?? [];
    return samples.length > maxDataPoints ? samples.slice(-maxDataPoints) : samples;
  };

  if (xAxisChannelKey) {
    const xSamples = recentSamples(xAxisChannelKey);
    if (xSamples.length === 0) return null;

    const series = selectedKeys.map((key) =>
      buildFacetedSeries(xSamples, recentSamples(key)),
    );
    if (!series.some(([xs]) => xs.length > 0)) return null;

    return [null, ...series] as unknown as uPlot.AlignedData;
  }

  const tsSet = new Set<number>();
  for (const key of selectedKeys) {
    for (const sample of recentSamples(key)) {
      tsSet.add(sample.timestampMs);
    }
  }

  if (tsSet.size === 0) return null;

  const sortedTs = [...tsSet].sort((a, b) => a - b);
  if (sortedTs.length === 1) {
    sortedTs.push(sortedTs[0] + 1);
  }

  const xs = sortedTs.map((ts) => toRelSec(ts, startedAtMs, mode));
  const ys = selectedKeys.map((key) => {
    const valueByTs = new Map<number, number>();
    for (const sample of recentSamples(key)) {
      valueByTs.set(sample.timestampMs, sample.value);
    }
    return sortedTs.map((ts) => valueByTs.get(ts) ?? null);
  });

  return [xs, ...ys] as uPlot.AlignedData;
}

function computeFullWindow(
  xs: number[],
  minSpan = MIN_X_SPAN_S,
): { min: number; max: number } {
  if (xs.length === 0) return { min: 0, max: LIVE_WINDOW_S };

  let min = Infinity;
  let max = -Infinity;
  for (const x of xs) {
    if (!Number.isFinite(x)) continue;
    min = Math.min(min, x);
    max = Math.max(max, x);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: LIVE_WINDOW_S };
  }
  if (max - min < minSpan) {
    const span = Math.max(Math.abs(min) * 1e-6, minSpan);
    return { min: min - span / 2, max: min + span / 2 };
  }

  return { min, max };
}

function computeFollowWindow(
  xs: number[],
  span = LIVE_WINDOW_S,
  minSpan = MIN_X_SPAN_S,
): { min: number; max: number } {
  const safeSpan = Math.max(span, minSpan);
  if (xs.length === 0) return { min: 0, max: safeSpan };

  const first = xs[0];
  const last = xs[xs.length - 1];
  if (last - first <= safeSpan) {
    return {
      min: first,
      max: Math.max(last, first + safeSpan),
    };
  }

  return {
    min: last - safeSpan,
    max: last,
  };
}

function zoomRange(
  min: number,
  max: number,
  anchor: number,
  factor: number,
  minSpan: number,
): { min: number; max: number } | null {
  const nextMin = anchor - (anchor - min) * factor;
  const nextMax = anchor + (max - anchor) * factor;
  if (nextMax - nextMin < minSpan) return null;
  return { min: nextMin, max: nextMax };
}

function hasDataSamples(data: uPlot.AlignedData | null, faceted: boolean): boolean {
  if (!data || data.length < 2) return false;

  for (let seriesIndex = 1; seriesIndex < data.length; seriesIndex += 1) {
    const [, ys] = getSeriesArrays(data, seriesIndex, faceted);
    if (ys.some((value) => value != null && !Number.isNaN(value))) {
      return true;
    }
  }

  return false;
}

function configurePlotDrag(plot: uPlot, dragMode: DragMode) {
  const drag = plot.cursor.drag;
  if (!drag) return;

  drag.x = dragMode === 'zoom';
  drag.y = dragMode === 'zoom';
  drag.setScale = false;
  plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
}

export default function PlotChartPanel({
  sessionId,
  config,
  messageOptions,
  sampleMap,
  maxDataPoints: configuredMaxDataPoints,
  sessionStartedAtMs,
  timelineMode,
  indexedHlog,
  onConfigChange,
  onRemove,
  onMaxDataPointsChange,
  clearEpoch,
}: Props) {
  const initialViewState = config.viewState ?? EMPTY_PLOT_VIEW_STATE;
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const plotHostRef = useRef<HTMLDivElement | null>(null);
  const messageMenuRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);
  const configRef = useRef(config);
  const dataRef = useRef<uPlot.AlignedData | null>(null);
  const tooltipWidthsRef = useRef<TooltipWidths>({ time: 3, valuesByKey: new Map() });
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const interactionsCleanupRef = useRef<(() => void) | null>(null);
  const sampleMapRef = useRef(sampleMap);
  const liveUpdateFrameRef = useRef<number | null>(null);
  const lastPlotRefreshAtRef = useRef(0);
  const xViewManuallyAdjustedRef = useRef(initialViewState.xManuallyAdjusted);
  const xLiveFollowSpanRef = useRef<number | null>(null);

  const pausedRef = useRef(config.paused);
  const dragModeRef = useRef(config.dragMode);
  const yModeRef = useRef(config.yMode);
  const fixedYRangeRef = useRef(config.fixedYRange);
  const xAxisChannelKey = config.xAxisChannelKey ?? '';
  const indexedTimeMode = indexedHlog && !xAxisChannelKey;
  const xAxisChannelKeyRef = useRef(xAxisChannelKey);
  const indexedTimeModeRef = useRef(indexedTimeMode);
  const indexedQueryReadyRef = useRef(false);
  const indexedQuerySequenceRef = useRef(0);
  const indexedQueryTimerRef = useRef<number | null>(null);
  const indexedQuerySchedulerRef = useRef<(range: PlotAxisRange) => void>(() => {});
  const indexedFullRangeRef = useRef<PlotAxisRange | null>(null);
  const indexedQueryResponseRef = useRef<SessionPlotQueryResponse | null>(null);
  const indexedQueriedKeysRef = useRef<Set<string>>(new Set());
  const decimalPlaces = normalizeDecimalPlaces(config.decimalPlaces);
  const decimalPlacesRef = useRef(decimalPlaces);
  const maxDataPoints = normalizeChannelSampleLimit(configuredMaxDataPoints);
  const maxDataPointsRef = useRef(maxDataPoints);
  const heightRef = useRef(config.height);
  const selectedKeysRef = useRef<string[]>([]);
  const hiddenKeysRef = useRef<Set<string>>(new Set());
  const mouseInsideRef = useRef(false);
  const viewRef = useRef<{
    x: { min: number; max: number } | null;
    y: { min: number; max: number } | null;
  }>({
    x: cloneRange(initialViewState.x),
    y: cloneRange(initialViewState.y),
  });
  const clearEpochRef = useRef(clearEpoch);
  const handledClearEpochRef = useRef(clearEpoch);

  const onConfigChangeRef = useRef(onConfigChange);

  const [cursorInfo, setCursorInfo] = useState<CursorInfo | null>(null);
  const [tooltipWidth, setTooltipWidth] = useState(0);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [indexedQueryResponse, setIndexedQueryResponse] =
    useState<SessionPlotQueryResponse | null>(null);
  const [indexedQueryLoading, setIndexedQueryLoading] = useState(false);
  const [indexedQueryError, setIndexedQueryError] = useState<string | null>(null);
  const [messageMenuOpen, setMessageMenuOpen] = useState(false);
  const [plotTheme, setPlotTheme] = useState(readPlotTheme);
  const hiddenChannelKeys = config.hiddenChannelKeys ?? EMPTY_HIDDEN_CHANNEL_KEYS;
  const plotThemeRef = useRef(plotTheme);

  useLayoutEffect(() => {
    plotThemeRef.current = plotTheme;
  }, [plotTheme]);

  useEffect(() => {
    const handleThemeChange = () => setPlotTheme(readPlotTheme());
    window.addEventListener(THEME_CHANGE_EVENT, handleThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, handleThemeChange);
  }, []);

  useEffect(() => {
    if (!messageMenuOpen) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      if (!messageMenuRef.current?.contains(event.target as Node)) {
        setMessageMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMessageMenuOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [messageMenuOpen]);

  const fieldByKey = useMemo(() => {
    const map = new Map<string, PlotFieldOption>();
    for (const message of messageOptions) {
      for (const field of message.fields) {
        map.set(field.channelKey, field);
      }
    }
    return map;
  }, [messageOptions]);

  const selectedMessage = useMemo(
    () =>
      messageOptions.find((message) => message.messageName === config.selectedMessageName) ?? null,
    [config.selectedMessageName, messageOptions],
  );

  const selectableFields = selectedMessage?.fields ?? [];
  const xAxisField = xAxisChannelKey ? fieldByKey.get(xAxisChannelKey) ?? null : null;

  const selectedFieldOptions = useMemo(
    () =>
      config.selectedChannelKeys
        .map((key) => fieldByKey.get(key))
        .filter((field): field is PlotFieldOption => field !== undefined)
        .map((field) => ({
          ...field,
          displayName: config.seriesLabels?.[field.channelKey] ?? field.displayName,
        })) as PlotFieldOption[],
    [config.selectedChannelKeys, config.seriesLabels, fieldByKey],
  );

  const selectedFieldOptionsRef = useRef(selectedFieldOptions);
  const plottedKeysRef = useRef<string[]>([]);
  const selectedKeys = useMemo(
    () => selectedFieldOptions.map((field) => field.channelKey),
    [selectedFieldOptions],
  );
  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const hiddenKeySet = useMemo(
    () => new Set(hiddenChannelKeys.filter((key) => selectedKeySet.has(key))),
    [hiddenChannelKeys, selectedKeySet],
  );

  useLayoutEffect(() => {
    configRef.current = config;
    onConfigChangeRef.current = onConfigChange;
  });

  useLayoutEffect(() => {
    pausedRef.current = config.paused;
    dragModeRef.current = config.dragMode;
    yModeRef.current = config.yMode;
    xAxisChannelKeyRef.current = xAxisChannelKey;
    indexedTimeModeRef.current = indexedTimeMode;
    maxDataPointsRef.current = maxDataPoints;
    heightRef.current = config.height;
    selectedFieldOptionsRef.current = selectedFieldOptions;
    selectedKeysRef.current = selectedKeys;
    hiddenKeysRef.current = hiddenKeySet;
    sampleMapRef.current = sampleMap;
  }, [
    config.dragMode,
    config.height,
    config.paused,
    config.yMode,
    hiddenKeySet,
    indexedTimeMode,
    maxDataPoints,
    sampleMap,
    selectedFieldOptions,
    selectedKeys,
    xAxisChannelKey,
  ]);

  const selectedFieldKeySignature = useMemo(
    () => selectedFieldOptions.map((field) => field.channelKey).join('\u0000'),
    [selectedFieldOptions],
  );
  const hasSelectedFields = selectedFieldOptions.length > 0;

  const hiddenKeySignature = useMemo(
    () => [...hiddenKeySet].join('\u0000'),
    [hiddenKeySet],
  );
  const hasCursorInfo = cursorInfo !== null;

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    if (!tooltip) return;

    const updateWidth = () => {
      const nextWidth = tooltip.getBoundingClientRect().width;
      setTooltipWidth((currentWidth) =>
        Math.abs(currentWidth - nextWidth) < 0.5 ? currentWidth : nextWidth,
      );
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(tooltip);
    return () => observer.disconnect();
  }, [hasCursorInfo, selectedFieldKeySignature]);

  const indexedSeriesByKey = useMemo(
    () => new Map(indexedQueryResponse?.series.map((series) => [series.channelKey, series]) ?? []),
    [indexedQueryResponse],
  );
  const hasSamples = indexedTimeMode
    ? selectedFieldOptions.some(
        (field) => (indexedSeriesByKey.get(field.channelKey)?.returnedSampleCount ?? 0) > 0,
      )
    : selectedFieldOptions.some(
        (field) => (sampleMap[field.channelKey]?.length ?? 0) > 0,
      );
  const retainedSampleCounts = selectedFieldOptions.map((field) =>
    Math.min(sampleMap[field.channelKey]?.length ?? 0, maxDataPoints),
  );
  const minimumSampleCount = retainedSampleCounts.length > 0
    ? Math.min(...retainedSampleCounts)
    : 0;
  const maximumSampleCount = retainedSampleCounts.length > 0
    ? Math.max(...retainedSampleCounts)
    : 0;
  const sampleCountLabel = minimumSampleCount === maximumSampleCount
    ? maximumSampleCount.toLocaleString()
    : `${minimumSampleCount.toLocaleString()}-${maximumSampleCount.toLocaleString()}`;
  const sampleCountTitle = selectedFieldOptions.length > 0
    ? selectedFieldOptions
        .map((field, index) => `${field.displayName}: ${retainedSampleCounts[index].toLocaleString()}`)
        .join('\n')
    : 'No fields selected';
  const indexedCountLabel = (key: 'returnedSampleCount' | 'visibleSampleCount' | 'totalSampleCount') => {
    const counts = selectedFieldOptions.map(
      (field) => indexedSeriesByKey.get(field.channelKey)?.[key] ?? 0,
    );
    if (counts.length === 0) return '0';
    const minimum = Math.min(...counts);
    const maximum = Math.max(...counts);
    return minimum === maximum
      ? maximum.toLocaleString()
      : `${minimum.toLocaleString()}-${maximum.toLocaleString()}`;
  };
  const indexedSampleCountTitle = selectedFieldOptions.length > 0
    ? selectedFieldOptions
        .map((field) => {
          const series = indexedSeriesByKey.get(field.channelKey);
          if (!series) return `${field.displayName}: waiting`;
          const mode = series.exact ? 'exact' : 'Min/Max';
          return `${field.displayName}: ${series.returnedSampleCount.toLocaleString()} rendered / ${series.visibleSampleCount.toLocaleString()} visible / ${series.totalSampleCount.toLocaleString()} total (${mode})`;
        })
        .join('\n')
    : 'No fields selected';

  const persistViewState = useCallback(() => {
    const nextViewState: PlotViewState = {
      x: cloneRange(viewRef.current.x),
      y: cloneRange(viewRef.current.y),
      xManuallyAdjusted: xViewManuallyAdjustedRef.current,
    };
    const currentConfig = configRef.current;
    const currentViewState = currentConfig.viewState ?? EMPTY_PLOT_VIEW_STATE;
    if (viewStatesEqual(currentViewState, nextViewState)) return;

    onConfigChangeRef.current({
      ...currentConfig,
      viewState: nextViewState,
    });
  }, []);

  const destroyPlot = useCallback(() => {
    if (liveUpdateFrameRef.current != null) {
      cancelAnimationFrame(liveUpdateFrameRef.current);
      liveUpdateFrameRef.current = null;
    }
    interactionsCleanupRef.current?.();
    interactionsCleanupRef.current = null;

    if (plotRef.current) {
      persistViewState();
      plotRef.current.destroy();
      plotRef.current = null;
    }
    plottedKeysRef.current = [];
  }, [persistViewState]);

  const applyYScaleForCurrentWindow = useCallback((plot: uPlot) => {
    const data = dataRef.current;
    if (!data) return;

    const xScale = plot.scales.x;
    if (xScale.min == null || xScale.max == null) return;

    const nextRange = computeYRange(
      data,
      selectedKeysRef.current,
      hiddenKeysRef.current,
      xScale.min,
      xScale.max,
      Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
    );
    plot.batch(() => plot.setScale('y', nextRange));
    viewRef.current.y = nextRange;
  }, []);

  const commitScaleRanges = useCallback(
    (
      plot: uPlot,
      nextX: { min: number; max: number } | null,
      nextY: { min: number; max: number } | null,
    ) => {
      if (!nextX && !nextY) return;

      plot.batch(() => {
        if (nextX) plot.setScale('x', nextX);
        if (nextY) plot.setScale('y', nextY);
      });

      if (nextX) viewRef.current.x = { ...nextX };
      if (nextY) viewRef.current.y = { ...nextY };
      if (nextX && indexedTimeModeRef.current && indexedQueryReadyRef.current) {
        indexedQuerySchedulerRef.current(nextX);
      }
    },
    [],
  );

  const applyScaleRanges = useCallback(
    (
      plot: uPlot,
      nextX: { min: number; max: number } | null,
      nextFixedY: { min: number; max: number } | null = null,
    ) => {
      const data = dataRef.current;
      const nextY =
        nextX && yModeRef.current === 'auto' && data
          ? computeYRange(
              data,
              selectedKeysRef.current,
              hiddenKeysRef.current,
              nextX.min,
              nextX.max,
              Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
            )
          : nextFixedY;

      commitScaleRanges(plot, nextX, nextY);
    },
    [commitScaleRanges],
  );

  const updateCursorOverlay = useCallback(
    (plot: uPlot) => {
      if (!mouseInsideRef.current) return;

      const data = dataRef.current;
      const cursorLeft = plot.cursor.left;
      if (
        !data ||
        cursorLeft == null ||
        cursorLeft < 0 ||
        cursorLeft > plot.over.clientWidth
      ) {
        setCursorInfo(null);
        return;
      }

      const faceted = Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current;
      const x = plot.posToVal(cursorLeft, 'x');
      const overRect = plot.over.getBoundingClientRect();
      const wrapper = wrapperRef.current;
      const wrapperRect = wrapper?.getBoundingClientRect();
      const overOffsetLeft = overRect.left - (wrapperRect?.left ?? 0);
      const overOffsetTop = overRect.top - (wrapperRect?.top ?? 0);

      const options = selectedFieldOptionsRef.current;
      const values: CursorSeriesValue[] = [];
      let nearestPointX = x;
      let nearestPointDistance = Infinity;
      options.forEach((field, seriesIndex) => {
        if (hiddenKeysRef.current.has(field.channelKey)) return;

        const [xs, ys] = getSeriesArrays(data, seriesIndex + 1, faceted);
        const point = faceted
          ? indexedTimeModeRef.current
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
            plotThemeRef.current.series[
              seriesIndex % plotThemeRef.current.series.length
            ],
          value: point.value,
          markerLeft: overOffsetLeft + markerLeft,
          markerTop: overOffsetTop + markerTop,
          labelWidthCh: Math.max(4, Array.from(field.displayName).length + 1),
          valueWidthCh: tooltipWidthsRef.current.valuesByKey.get(field.channelKey) ?? 6,
        });
      });

      if (values.length === 0) {
        setCursorInfo(null);
        return;
      }

      setCursorInfo({
        left: overOffsetLeft + cursorLeft,
        top:
          overOffsetTop + (plot.cursor.top ?? plot.over.clientHeight / 2),
        containerWidth: wrapper?.clientWidth ?? overRect.right,
        x: nearestPointX,
        timeWidthCh: tooltipWidthsRef.current.time,
        values,
      });
    },
    [],
  );

  const setCursorToIndex = useCallback(
    (plot: uPlot, index: number) => {
      const data = dataRef.current;
      if (!data) return;

      const xs = getPrimaryXs(
        data,
        Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
      );
      if (index < 0 || index >= xs.length) return;

      const xPos = plot.valToPos(xs[index], 'x');
      const yPos = plot.cursor.top ?? plot.over.clientHeight / 2;
      plot.setCursor({ left: xPos, top: yPos }, false);
      updateCursorOverlay(plot);
    },
    [updateCursorOverlay],
  );

  const syncCursorToLatest = useCallback(
    (plot: uPlot) => {
      const data = dataRef.current;
      const faceted = Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current;
      if (!hasDataSamples(data, faceted)) {
        setCursorInfo(null);
        return;
      }

      const xs = getPrimaryXs(data!, faceted);
      setCursorToIndex(plot, xs.length - 1);
    },
    [setCursorToIndex],
  );

  const runIndexedPlotQuery = useCallback(
    async (
      range: PlotAxisRange | null,
      resetView: boolean,
      scheduledSequence?: number,
    ) => {
      if (!indexedTimeModeRef.current || selectedKeysRef.current.length === 0) return;
      const plot = plotRef.current;
      if (!plot) return;

      const sequence = scheduledSequence ?? indexedQuerySequenceRef.current + 1;
      indexedQuerySequenceRef.current = sequence;
      setIndexedQueryLoading(true);
      setIndexedQueryError(null);

      try {
        const sourceRange = indexedFullRangeRef.current;
        const queryRange = range && sourceRange
          ? {
              min: Math.max(range.min, sourceRange.min),
              max: Math.min(range.max, sourceRange.max),
            }
          : range;
        if (queryRange && queryRange.min > queryRange.max) {
          setIndexedQueryLoading(false);
          return;
        }
        const response = await querySessionPlotData({
          sessionId,
          channelKeys: selectedKeysRef.current,
          startTimeUs: queryRange == null
            ? undefined
            : Math.max(0, Math.floor(queryRange.min * 1_000_000)),
          endTimeUs: queryRange == null
            ? undefined
            : Math.max(0, Math.ceil(queryRange.max * 1_000_000)),
          targetPointsPerSeries: indexedPlotTargetPoints(plot.width),
        });
        if (
          sequence !== indexedQuerySequenceRef.current
          || plotRef.current !== plot
          || !indexedTimeModeRef.current
        ) {
          return;
        }

        const fields = selectedFieldOptionsRef.current;
        const nextData = buildIndexedTimeData(
          response,
          fields.map((field) => field.channelKey),
        );
        const fullRange = computeFullWindow([
          response.fullStartTimeUs / 1_000_000,
          response.fullEndTimeUs / 1_000_000,
        ]);
        indexedFullRangeRef.current = fullRange;
        dataRef.current = nextData;
        tooltipWidthsRef.current = computeTooltipWidths(
          nextData,
          fields,
          decimalPlacesRef.current,
          true,
        );
        plot.setData(nextData, false);

        const nextWindow = resetView ? fullRange : range ?? fullRange;
        const nextY = yModeRef.current === 'auto'
          ? computeYRange(
              nextData,
              selectedKeysRef.current,
              hiddenKeysRef.current,
              nextWindow.min,
              nextWindow.max,
              true,
            )
          : fixedYRangeRef.current;
        plot.batch(() => {
          if (resetView) plot.setScale('x', nextWindow);
          if (nextY) plot.setScale('y', nextY);
        });
        if (resetView) viewRef.current.x = { ...nextWindow };
        if (nextY) viewRef.current.y = { ...nextY };

        indexedQueryReadyRef.current = true;
        indexedQueryResponseRef.current = response;
        indexedQueriedKeysRef.current = new Set(
          response.series.map((series) => series.channelKey),
        );
        setIndexedQueryResponse(response);
        setIndexedQueryLoading(false);
        if (!mouseInsideRef.current) {
          syncCursorToLatest(plot);
        } else {
          updateCursorOverlay(plot);
        }
      } catch (error) {
        if (sequence !== indexedQuerySequenceRef.current) return;
        setIndexedQueryLoading(false);
        setIndexedQueryError(error instanceof Error ? error.message : String(error));
      }
    },
    [sessionId, syncCursorToLatest, updateCursorOverlay],
  );

  const scheduleIndexedPlotQuery = useCallback(
    (range: PlotAxisRange) => {
      if (!indexedTimeModeRef.current) return;
      if (indexedQueryTimerRef.current != null) {
        window.clearTimeout(indexedQueryTimerRef.current);
      }
      const sequence = indexedQuerySequenceRef.current + 1;
      indexedQuerySequenceRef.current = sequence;
      indexedQueryTimerRef.current = window.setTimeout(() => {
        indexedQueryTimerRef.current = null;
        void runIndexedPlotQuery(range, false, sequence);
      }, INDEXED_PLOT_QUERY_DEBOUNCE_MS);
    },
    [runIndexedPlotQuery],
  );

  useLayoutEffect(() => {
    indexedQuerySchedulerRef.current = scheduleIndexedPlotQuery;
  }, [scheduleIndexedPlotQuery]);

  const applySeriesVisibility = useCallback(
    (plot: uPlot, preserveCurrentScales = false) => {
      const options = selectedFieldOptionsRef.current;
      const data = dataRef.current;
      const xScale = plot.scales.x;
      const yScale = plot.scales.y;
      const currentX =
        xScale.min != null && xScale.max != null
          ? { min: xScale.min, max: xScale.max }
          : cloneRange(viewRef.current.x);
      const currentY =
        yScale.min != null && yScale.max != null
          ? { min: yScale.min, max: yScale.max }
          : cloneRange(viewRef.current.y);
      const nextY =
        preserveCurrentScales
          ? currentY
          : yModeRef.current === 'auto' && data && currentX
            ? computeYRange(
                data,
                selectedKeysRef.current,
                hiddenKeysRef.current,
                currentX.min,
                currentX.max,
                Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
              )
            : fixedYRangeRef.current;

      plot.batch(() => {
        options.forEach((field, seriesIndex) => {
          plot.setSeries(
            seriesIndex + 1,
            { show: !hiddenKeysRef.current.has(field.channelKey) },
            false,
          );
        });

        // uPlot clears scales when series visibility changes. Restore the
        // active view in the same batch; direct legend toggles preserve both
        // axes exactly instead of recomputing Auto Y.
        if (currentX) plot.setScale('x', currentX);
        if (nextY) plot.setScale('y', nextY);
      });

      if (currentX) viewRef.current.x = { ...currentX };
      if (nextY) {
        viewRef.current.y = { ...nextY };
        if (yModeRef.current === 'fixed') {
          fixedYRangeRef.current = { ...nextY };
        }
      }
      updateCursorOverlay(plot);
    },
    [updateCursorOverlay],
  );

  const refreshLivePlot = useCallback(() => {
    liveUpdateFrameRef.current = null;
    if (indexedTimeModeRef.current) return;

    const plot = plotRef.current;
    const fields = selectedFieldOptionsRef.current;
    const currentXAxisChannelKey = xAxisChannelKeyRef.current;
    const allowPausedFacetedAutoRefresh =
      Boolean(currentXAxisChannelKey) && !xViewManuallyAdjustedRef.current;
    if (
      !plot ||
      fields.length === 0 ||
      (pausedRef.current && !allowPausedFacetedAutoRefresh)
    ) {
      return;
    }

    const faceted = Boolean(currentXAxisChannelKey);
    const aligned = buildAlignedData(
      sampleMapRef.current,
      fields.map((field) => field.channelKey),
      currentXAxisChannelKey,
      maxDataPointsRef.current,
      sessionStartedAtMs,
      timelineMode,
    );
    const nextData = aligned ?? emptyPlotData(fields.length, faceted);

    dataRef.current = nextData;
    tooltipWidthsRef.current = computeTooltipWidths(
      nextData,
      fields,
      decimalPlacesRef.current,
      faceted,
    );
    plot.setData(nextData, false);

    const xs = getPrimaryXs(nextData, faceted);
    const minXSpan = faceted ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;
    const currentSpan =
      viewRef.current.x && Number.isFinite(viewRef.current.x.max - viewRef.current.x.min)
        ? viewRef.current.x.max - viewRef.current.x.min
        : LIVE_WINDOW_S;
    const liveFollowSpan = xLiveFollowSpanRef.current;
    const nextWindow = faceted
      ? pausedRef.current && xViewManuallyAdjustedRef.current && viewRef.current.x
        ? viewRef.current.x
        : !pausedRef.current && liveFollowSpan != null
          ? computeFollowWindow(xs, liveFollowSpan, minXSpan)
          : computeFullWindow(xs, minXSpan)
      : computeFollowWindow(xs, currentSpan, minXSpan);

    applyScaleRanges(plot, nextWindow);
    if (!mouseInsideRef.current) {
      syncCursorToLatest(plot);
    } else {
      updateCursorOverlay(plot);
    }
  }, [
    applyScaleRanges,
    sessionStartedAtMs,
    syncCursorToLatest,
    timelineMode,
    updateCursorOverlay,
  ]);

  const attachInteractions = useCallback(
    (plot: uPlot) => {
      const wrapper = wrapperRef.current;
      const over = plot.over;
      if (!wrapper) return;

      let panning = false;
      let panX = false;
      let panY = false;
      let lastClientX = 0;
      let lastClientY = 0;

      const trackCustomXRangeInteraction = (nextX: { min: number; max: number }) => {
        if (!xAxisChannelKeyRef.current) return;

        if (pausedRef.current) {
          xViewManuallyAdjustedRef.current = true;
          xLiveFollowSpanRef.current = null;
          return;
        }

        xViewManuallyAdjustedRef.current = false;
        xLiveFollowSpanRef.current = nextX.max - nextX.min;
      };

      const handleWheel = (event: WheelEvent) => {
        if (event.shiftKey) {
          event.preventDefault();
          const scrollContainer = wrapper.closest<HTMLElement>('[data-plot-scroll-container]');
          const scrollDelta =
            Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
          scrollContainer?.scrollBy({ top: scrollDelta });
          return;
        }

        event.preventDefault();

        const overRect = over.getBoundingClientRect();
        const plotX = clamp(event.clientX - overRect.left, 0, overRect.width);
        const plotY = clamp(event.clientY - overRect.top, 0, overRect.height);

        const inPlotRegion =
          event.clientX >= overRect.left &&
          event.clientX <= overRect.right &&
          event.clientY >= overRect.top &&
          event.clientY <= overRect.bottom;
        const inXAxisRegion =
          event.clientX >= overRect.left &&
          event.clientX <= overRect.right &&
          event.clientY > overRect.bottom;
        const inYAxisRegion =
          event.clientY >= overRect.top &&
          event.clientY <= overRect.bottom &&
          event.clientX < overRect.left;

        const xScale = plot.scales.x;
        const yScale = plot.scales.y;
        const factor = event.deltaY < 0 ? 0.85 : 1.15;
        const minXSpan = xAxisChannelKeyRef.current ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;

        let nextX: { min: number; max: number } | null = null;
        let nextY: { min: number; max: number } | null = null;

        if ((inPlotRegion || inXAxisRegion) && xScale.min != null && xScale.max != null) {
          const anchorX = plot.posToVal(plotX, 'x');
          nextX = zoomRange(xScale.min, xScale.max, anchorX, factor, minXSpan);
        }

        if (
          yModeRef.current === 'fixed' &&
          (inPlotRegion || inYAxisRegion) &&
          yScale.min != null &&
          yScale.max != null
        ) {
          const anchorY = plot.posToVal(plotY, 'y');
          nextY = zoomRange(yScale.min, yScale.max, anchorY, factor, MIN_Y_SPAN);
        }

        if (nextX && !pausedRef.current) {
          const facetedX =
            Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current;
          const xs = dataRef.current
            ? getPrimaryXs(dataRef.current, facetedX)
            : [];
          nextX = computeFollowWindow(xs ?? [], nextX.max - nextX.min, minXSpan);
        }

        if (inXAxisRegion && nextX) {
          trackCustomXRangeInteraction(nextX);
          applyScaleRanges(plot, nextX);
          updateCursorOverlay(plot);
          return;
        }

        if (inYAxisRegion && nextY) {
          applyScaleRanges(plot, null, nextY);
          updateCursorOverlay(plot);
          return;
        }

        if (nextX) trackCustomXRangeInteraction(nextX);
        applyScaleRanges(plot, nextX, nextY);

        updateCursorOverlay(plot);
      };

      const handleMouseDown = (event: MouseEvent) => {
        if (dragModeRef.current !== 'pan' || event.button !== 0) return;
        panX = pausedRef.current;
        panY = yModeRef.current === 'fixed';
        if (!panX && !panY) return;

        event.preventDefault();
        panning = true;
        lastClientX = event.clientX;
        lastClientY = event.clientY;
      };

      const handleMouseMove = (event: MouseEvent) => {
        if (!panning) return;

        const xScale = plot.scales.x;
        const yScale = plot.scales.y;
        if (xScale.min == null || xScale.max == null) return;

        const width = over.clientWidth || 1;
        const height = over.clientHeight || 1;
        const dxPx = event.clientX - lastClientX;
        const dyPx = event.clientY - lastClientY;
        lastClientX = event.clientX;
        lastClientY = event.clientY;

        let nextX: { min: number; max: number } | null = null;
        let nextY: { min: number; max: number } | null = null;

        if (panX) {
          const xSpan = xScale.max - xScale.min;
          const dxValue = (dxPx / width) * xSpan;
          nextX = { min: xScale.min - dxValue, max: xScale.max - dxValue };
          if (xAxisChannelKeyRef.current) {
            xViewManuallyAdjustedRef.current = true;
            xLiveFollowSpanRef.current = null;
          }
        }

        if (
          panY &&
          yScale.min != null &&
          yScale.max != null
        ) {
          const ySpan = yScale.max - yScale.min;
          const dyValue = -(dyPx / height) * ySpan;
          nextY = { min: yScale.min - dyValue, max: yScale.max - dyValue };
        }

        applyScaleRanges(plot, nextX, nextY);
        updateCursorOverlay(plot);
      };

      const stopPanning = () => {
        panning = false;
        panX = false;
        panY = false;
      };

      const handleMouseEnter = () => {
        mouseInsideRef.current = true;
      };

      const handleMouseLeave = () => {
        mouseInsideRef.current = false;
        setCursorInfo(null);
      };

      wrapper.addEventListener('wheel', handleWheel, { passive: false });
      over.addEventListener('mousedown', handleMouseDown);
      over.addEventListener('mouseenter', handleMouseEnter);
      over.addEventListener('mouseleave', handleMouseLeave);
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', stopPanning);

      interactionsCleanupRef.current = () => {
        wrapper.removeEventListener('wheel', handleWheel);
        over.removeEventListener('mousedown', handleMouseDown);
        over.removeEventListener('mouseenter', handleMouseEnter);
        over.removeEventListener('mouseleave', handleMouseLeave);
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', stopPanning);
      };
    },
    [applyScaleRanges, updateCursorOverlay],
  );

  // Validate selectedChannelKeys — prune invalid keys
  useEffect(() => {
    const validKeys = new Set(fieldByKey.keys());
    const nextKeys = config.selectedChannelKeys.filter((key) => validKeys.has(key));
    const nextHiddenChannelKeys = hiddenChannelKeys.filter((key) => nextKeys.includes(key));
    const xAxisBelongsToSelectedMessage =
      !xAxisChannelKey ||
      selectedMessage?.fields.some((field) => field.channelKey === xAxisChannelKey);
    const nextXAxisChannelKey = xAxisBelongsToSelectedMessage ? xAxisChannelKey : '';

    if (
      nextKeys.length !== config.selectedChannelKeys.length ||
      nextHiddenChannelKeys.length !== hiddenChannelKeys.length ||
      nextXAxisChannelKey !== xAxisChannelKey
    ) {
      onConfigChangeRef.current({
        ...config,
        selectedChannelKeys: nextKeys,
        hiddenChannelKeys: nextHiddenChannelKeys,
        xAxisChannelKey: nextXAxisChannelKey,
      });
    }
  }, [
    config.selectedChannelKeys,
    fieldByKey,
    config,
    hiddenChannelKeys,
    selectedMessage,
    xAxisChannelKey,
  ]);

  // Validate selectedMessageName — clear if the message no longer exists
  useEffect(() => {
    if (!config.selectedMessageName || selectedMessage) return;

    onConfigChangeRef.current({
      ...config,
      selectedMessageName: '',
    });
  }, [config.selectedMessageName, selectedMessage, config]);

  // Create / destroy uPlot
  useEffect(() => {
    const fields = selectedFieldOptionsRef.current;
    const faceted = Boolean(xAxisChannelKey) || indexedTimeMode;
    const previousView = {
      x: viewRef.current.x ? { ...viewRef.current.x } : null,
      y: viewRef.current.y ? { ...viewRef.current.y } : null,
    };
    const previousFixedYRange = fixedYRangeRef.current
      ? { ...fixedYRangeRef.current }
      : null;
    destroyPlot();
    dataRef.current = null;

    if (!plotHostRef.current || fields.length === 0) {
      return;
    }

    const aligned = indexedTimeMode
      ? indexedQueryResponseRef.current
        ? buildIndexedTimeData(
            indexedQueryResponseRef.current,
            fields.map((field) => field.channelKey),
          )
        : null
      : buildAlignedData(
          sampleMapRef.current,
          fields.map((field) => field.channelKey),
          xAxisChannelKey,
          maxDataPoints,
          sessionStartedAtMs,
          timelineMode,
        );
    const initialData = aligned ?? emptyPlotData(fields.length, faceted);
    dataRef.current = initialData;
    tooltipWidthsRef.current = computeTooltipWidths(
      initialData,
      fields,
      decimalPlacesRef.current,
      faceted,
    );

    const width = Math.max(
      360,
      Math.floor((wrapperRef.current?.getBoundingClientRect().width ?? 840) - 2),
    );

    const options: uPlot.Options = {
      mode: faceted ? 2 : 1,
      width,
      height: heightRef.current,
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
        setCursor: [(plot) => updateCursorOverlay(plot)],
        setSelect: [
          (plot) => {
            if (dragModeRef.current !== 'zoom') {
              plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
              return;
            }

            const { left, top, width: selectWidth, height: selectHeight } = plot.select;
            if (selectWidth <= 0 && selectHeight <= 0) return;

            let nextXRange: { min: number; max: number } | null = null;
            let nextYRange: { min: number; max: number } | null = null;

            if (selectWidth > 0) {
              const xMin = plot.posToVal(left, 'x');
              const xMax = plot.posToVal(left + selectWidth, 'x');
              let nextX = { min: Math.min(xMin, xMax), max: Math.max(xMin, xMax) };
              const minXSpan = xAxisChannelKeyRef.current
                ? MIN_VALUE_X_SPAN
                : MIN_X_SPAN_S;
              if (nextX.max - nextX.min >= minXSpan) {
                if (!pausedRef.current) {
                  const facetedX =
                    Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current;
                  const xs = dataRef.current
                    ? getPrimaryXs(dataRef.current, facetedX)
                    : [];
                  nextX = computeFollowWindow(
                    xs,
                    nextX.max - nextX.min,
                    minXSpan,
                  );
                }
                nextXRange = nextX;
                if (xAxisChannelKeyRef.current) {
                  if (pausedRef.current) {
                    xViewManuallyAdjustedRef.current = true;
                    xLiveFollowSpanRef.current = null;
                  } else {
                    xViewManuallyAdjustedRef.current = false;
                    xLiveFollowSpanRef.current = nextX.max - nextX.min;
                  }
                }
              }
            }

            if (yModeRef.current === 'fixed' && selectHeight > 0) {
              const yMax = plot.posToVal(top, 'y');
              const yMin = plot.posToVal(top + selectHeight, 'y');
              const nextY = { min: Math.min(yMin, yMax), max: Math.max(yMin, yMax) };
              if (nextY.max - nextY.min >= MIN_Y_SPAN) {
                nextYRange = nextY;
              }
            }

            if (nextXRange || nextYRange) {
              queueMicrotask(() => {
                if (plotRef.current !== plot) return;
                applyScaleRanges(plot, nextXRange, nextYRange);
                updateCursorOverlay(plot);
              });
            }

            plot.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
          },
        ],
        setScale: [
          (plot, scaleKey) => {
            if (scaleKey === 'x') {
              const scale = plot.scales.x;
              if (scale.min != null && scale.max != null) {
                viewRef.current.x = { min: scale.min, max: scale.max };
              }
            }

            if (scaleKey === 'y') {
              const scale = plot.scales.y;
              if (scale.min != null && scale.max != null) {
                viewRef.current.y = { min: scale.min, max: scale.max };
                if (yModeRef.current === 'fixed') {
                  fixedYRangeRef.current = { min: scale.min, max: scale.max };
                }
              }
            }
          },
        ],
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
            xAxisChannelKeyRef.current
              ? NUMERIC_AXIS_INCREMENTS
              : TIME_AXIS_INCREMENTS_S,
          values: (_plot, ticks) =>
            ticks.map((value) =>
              formatAxisTick(
                value,
                xAxisChannelKeyRef.current
                  ? decimalPlacesRef.current
                  : Math.max(3, decimalPlacesRef.current),
                xAxisChannelKeyRef.current ? '' : 's',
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
            wrapperRef.current?.style.setProperty('--plot-y-axis-size', `${nextSize}px`);
            return nextSize;
          },
          gap: 4,
          values: (_plot, ticks) =>
            ticks.map((value) => formatAxisTick(value, decimalPlacesRef.current)),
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

    const plot = new uPlot(options, initialData, plotHostRef.current);
    plotRef.current = plot;
    plottedKeysRef.current = fields.map((field) => field.channelKey);
    attachInteractions(plot);
    configurePlotDrag(plot, dragModeRef.current);
    applySeriesVisibility(plot);

    const initialXs = getPrimaryXs(initialData, faceted);
    const minXSpan = xAxisChannelKey ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;
    const fullWindow = computeFullWindow(initialXs, minXSpan);
    const fullXSpan = fullWindow.max - fullWindow.min;
    const currentSpan =
      previousView.x && Number.isFinite(previousView.x.max - previousView.x.min)
        ? previousView.x.max - previousView.x.min
        : xAxisChannelKey
          ? fullXSpan
          : LIVE_WINDOW_S;
    const shouldRestorePreviousX =
      previousView.x &&
      (!faceted || (pausedRef.current && xViewManuallyAdjustedRef.current));
    const initialWindow = shouldRestorePreviousX
      ? previousView.x!
      : faceted
        ? !pausedRef.current && xLiveFollowSpanRef.current != null
          ? computeFollowWindow(initialXs, xLiveFollowSpanRef.current, minXSpan)
          : fullWindow
        : pausedRef.current
          ? fullWindow
          : computeFollowWindow(initialXs, currentSpan, minXSpan);

    const initialYRange =
      previousView.y ??
      (yModeRef.current === 'auto'
        ? computeYRange(
            initialData,
            selectedKeysRef.current,
            hiddenKeysRef.current,
            initialWindow.min,
            initialWindow.max,
            faceted,
          )
        : previousFixedYRange ?? { min: -1, max: 1 });

    commitScaleRanges(plot, initialWindow, initialYRange);
    if (yModeRef.current === 'fixed') {
      fixedYRangeRef.current = initialYRange;
    }

    syncCursorToLatest(plot);

    return () => {
      destroyPlot();
    };
  }, [
    attachInteractions,
    applySeriesVisibility,
    applyScaleRanges,
    commitScaleRanges,
    destroyPlot,
    indexedTimeMode,
    hasSelectedFields,
    maxDataPoints,
    plotTheme,
    sessionStartedAtMs,
    syncCursorToLatest,
    timelineMode,
    updateCursorOverlay,
    xAxisChannelKey,
  ]);

  // Keep field add/remove operations inside the existing uPlot instance. This
  // preserves zoom, cursor, DOM, and interaction state instead of flashing a
  // newly constructed chart whenever a legend item is removed.
  useEffect(() => {
    const plot = plotRef.current;
    const previousData = dataRef.current;
    const previousKeys = plottedKeysRef.current;
    const fields = selectedFieldOptionsRef.current;
    const nextKeys = fields.map((field) => field.channelKey);
    if (
      !plot ||
      !previousData ||
      (previousKeys.length === nextKeys.length
        && previousKeys.every((key, index) => key === nextKeys[index]))
    ) {
      return;
    }

    const faceted = Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current;
    const nextKeySet = new Set(nextKeys);
    const previousIndexByKey = new Map(
      previousKeys.map((key, index) => [key, index]),
    );
    const workingKeys = [...previousKeys];
    const hasAddedField = nextKeys.some((key) => !previousIndexByKey.has(key));
    const rebuiltData =
      hasAddedField && !indexedTimeModeRef.current
        ? buildAlignedData(
            sampleMapRef.current,
            nextKeys,
            xAxisChannelKeyRef.current,
            maxDataPointsRef.current,
            sessionStartedAtMs,
            timelineMode,
          )
        : null;
    const nextData =
      rebuiltData ?? remapPlotData(previousData, previousKeys, nextKeys, faceted);

    plot.batch(() => {
      for (let index = workingKeys.length - 1; index >= 0; index -= 1) {
        if (nextKeySet.has(workingKeys[index])) continue;
        plot.delSeries(index + 1);
        workingKeys.splice(index, 1);
      }

      nextKeys.forEach((key, index) => {
        const currentIndex = workingKeys.indexOf(key);
        const moved = previousIndexByKey.get(key) !== index;
        if (currentIndex === index && !moved) return;

        if (currentIndex >= 0) {
          plot.delSeries(currentIndex + 1);
          workingKeys.splice(currentIndex, 1);
        }
        plot.addSeries(
          createPlotSeriesOptions(
            fields[index],
            index,
            plotThemeRef.current,
            faceted,
            indexedTimeModeRef.current,
          ),
          index + 1,
        );
        workingKeys.splice(index, 0, key);
      });
      // addSeries/delSeries change uPlot's series count immediately. Keep the
      // matching data shape in this same batch so uPlot never commits an
      // intermediate frame with missing series arrays.
      plot.setData(nextData, false);
    });

    plottedKeysRef.current = nextKeys;
    dataRef.current = nextData;
    tooltipWidthsRef.current = computeTooltipWidths(
      nextData,
      fields,
      decimalPlacesRef.current,
      faceted,
    );
    applySeriesVisibility(plot);

    if (!mouseInsideRef.current) {
      syncCursorToLatest(plot);
    } else {
      updateCursorOverlay(plot);
    }
  }, [
    applySeriesVisibility,
    selectedFieldKeySignature,
    sessionStartedAtMs,
    syncCursorToLatest,
    timelineMode,
    updateCursorOverlay,
  ]);

  useEffect(() => {
    if (!indexedTimeMode || selectedKeys.length === 0 || !plotRef.current) {
      indexedQueryReadyRef.current = false;
      indexedFullRangeRef.current = null;
      indexedQueryResponseRef.current = null;
      indexedQueriedKeysRef.current = new Set();
      setIndexedQueryResponse(null);
      setIndexedQueryLoading(false);
      setIndexedQueryError(null);
      return;
    }

    const alreadyLoaded = selectedKeys.every((key) =>
      indexedQueriedKeysRef.current.has(key),
    );
    if (indexedQueryReadyRef.current && alreadyLoaded && dataRef.current) {
      return;
    }

    const resetView = !indexedQueryReadyRef.current;
    if (resetView) {
      indexedFullRangeRef.current = null;
      indexedQueryResponseRef.current = null;
      indexedQueriedKeysRef.current = new Set();
      setIndexedQueryResponse(null);
    }
    void runIndexedPlotQuery(resetView ? null : viewRef.current.x, resetView);

    return () => {
      indexedQuerySequenceRef.current += 1;
      if (indexedQueryTimerRef.current != null) {
        window.clearTimeout(indexedQueryTimerRef.current);
        indexedQueryTimerRef.current = null;
      }
    };
  }, [
    indexedTimeMode,
    plotTheme,
    runIndexedPlotQuery,
    selectedKeys,
  ]);

  // Sync drag mode to uPlot cursor
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;

    configurePlotDrag(plot, config.dragMode);

    if (
      !config.paused
      && hasDataSamples(
        dataRef.current,
        Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
      )
    ) {
      syncCursorToLatest(plot);
    }
  }, [config.dragMode, config.paused, syncCursorToLatest]);

  // Coalesce high-frequency sample events into at most one full plot refresh per frame.
  useEffect(() => {
    if (indexedTimeMode) return;
    if (clearEpochRef.current !== clearEpoch) {
      clearEpochRef.current = clearEpoch;
      return;
    }

    const shouldRefreshPausedFaceted =
      pausedRef.current &&
      Boolean(xAxisChannelKeyRef.current) &&
      !xViewManuallyAdjustedRef.current;
    if (
      (pausedRef.current && !shouldRefreshPausedFaceted) ||
      liveUpdateFrameRef.current != null
    ) {
      return;
    }

    const refreshWhenDue = (frameTime: number) => {
      if (pausedRef.current && !shouldRefreshPausedFaceted) {
        liveUpdateFrameRef.current = null;
        return;
      }

      const lastRefreshAt = lastPlotRefreshAtRef.current;
      if (
        lastRefreshAt > 0 &&
        frameTime - lastRefreshAt < PLOT_FRAME_INTERVAL_MS - 0.5
      ) {
        liveUpdateFrameRef.current = requestAnimationFrame(refreshWhenDue);
        return;
      }

      const nextRefreshAt = lastRefreshAt + PLOT_FRAME_INTERVAL_MS;
      lastPlotRefreshAtRef.current =
        lastRefreshAt === 0 || frameTime - nextRefreshAt > PLOT_FRAME_INTERVAL_MS
          ? frameTime
          : nextRefreshAt;
      refreshLivePlot();
    };

    liveUpdateFrameRef.current = requestAnimationFrame(refreshWhenDue);
  }, [
    clearEpoch,
    config.paused,
    indexedTimeMode,
    refreshLivePlot,
    sampleMap,
    selectedFieldKeySignature,
  ]);

  // Y mode / fixed range
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;

    if (config.yMode === 'fixed') {
      const yScale = plot.scales.y;
      const nextRange =
        config.fixedYRange ??
        (yScale.min != null && yScale.max != null
          ? { min: yScale.min, max: yScale.max }
          : { min: -1, max: 1 });

      fixedYRangeRef.current = nextRange;
      commitScaleRanges(plot, null, nextRange);
      updateCursorOverlay(plot);
      return;
    }

    fixedYRangeRef.current = null;
    applyYScaleForCurrentWindow(plot);
    updateCursorOverlay(plot);
  }, [
    applyYScaleForCurrentWindow,
    commitScaleRanges,
    config.fixedYRange,
    config.yMode,
    updateCursorOverlay,
  ]);

  // Series visibility
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;

    applySeriesVisibility(plot, true);
  }, [applySeriesVisibility, hiddenKeySignature]);

  // Number presentation precision
  useEffect(() => {
    decimalPlacesRef.current = decimalPlaces;
    const plot = plotRef.current;
    const data = dataRef.current;
    if (!plot || !data) return;

    tooltipWidthsRef.current = computeTooltipWidths(
      data,
      selectedFieldOptionsRef.current,
      decimalPlaces,
      Boolean(xAxisChannelKeyRef.current) || indexedTimeModeRef.current,
    );
    plot.redraw(true, true);
    updateCursorOverlay(plot);
  }, [decimalPlaces, updateCursorOverlay]);

  // ResizeObserver for container width
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const observer = new ResizeObserver(() => {
      const plot = plotRef.current;
      if (!plot) return;

      const width = Math.max(360, Math.floor(wrapper.getBoundingClientRect().width - 2));
      if (width !== plot.width) {
        plot.batch(() => plot.setSize({ width, height: plot.height }));
        if (indexedTimeModeRef.current && indexedQueryReadyRef.current && viewRef.current.x) {
          indexedQuerySchedulerRef.current(viewRef.current.x);
        }
      }
      updateCursorOverlay(plot);
    });

    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [updateCursorOverlay]);

  // Height changes
  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    plot.setSize({ width: plot.width, height: config.height });
    updateCursorOverlay(plot);
  }, [config.height, updateCursorOverlay]);

  // Clear epoch — rebuild data, reset view
  useEffect(() => {
    if (handledClearEpochRef.current === clearEpoch) return;
    handledClearEpochRef.current = clearEpoch;
    clearEpochRef.current = clearEpoch;
    xViewManuallyAdjustedRef.current = false;
    xLiveFollowSpanRef.current = null;
    if (liveUpdateFrameRef.current != null) {
      cancelAnimationFrame(liveUpdateFrameRef.current);
      liveUpdateFrameRef.current = null;
    }

    const plot = plotRef.current;
    if (!plot) return;
    const fields = selectedFieldOptionsRef.current;
    if (indexedTimeModeRef.current) {
      void runIndexedPlotQuery(null, true);
      return;
    }

    const aligned = buildAlignedData(
      sampleMapRef.current,
      fields.map((field) => field.channelKey),
      xAxisChannelKey,
      maxDataPoints,
      sessionStartedAtMs,
      timelineMode,
    );
    const faceted = Boolean(xAxisChannelKey);
    const nextData = aligned ?? emptyPlotData(fields.length, faceted);

    dataRef.current = nextData;
    tooltipWidthsRef.current = computeTooltipWidths(
      nextData,
      fields,
      decimalPlacesRef.current,
      faceted,
    );
    plot.setData(nextData, false);

    const xs = getPrimaryXs(nextData, faceted);
    const minXSpan = xAxisChannelKey ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;
    const nextWindow = pausedRef.current || xAxisChannelKey
      ? computeFullWindow(xs, minXSpan)
      : computeFollowWindow(xs, LIVE_WINDOW_S, minXSpan);
    applyScaleRanges(plot, nextWindow);
    applySeriesVisibility(plot);

    syncCursorToLatest(plot);
  }, [
    applySeriesVisibility,
    applyScaleRanges,
    clearEpoch,
    maxDataPoints,
    selectedFieldKeySignature,
    sessionStartedAtMs,
    syncCursorToLatest,
    timelineMode,
    runIndexedPlotQuery,
    xAxisChannelKey,
  ]);

  const togglePause = () => {
    if (indexedHlog) return;
    const nextPaused = !config.paused;
    const nextViewState = config.viewState ?? EMPTY_PLOT_VIEW_STATE;

    if (!nextPaused && xAxisChannelKey && viewRef.current.x) {
      xViewManuallyAdjustedRef.current = false;
      xLiveFollowSpanRef.current = Math.max(
        viewRef.current.x.max - viewRef.current.x.min,
        MIN_VALUE_X_SPAN,
      );
    }

    onConfigChange({
      ...config,
      paused: nextPaused,
      viewState: !nextPaused && xAxisChannelKey
        ? {
            ...nextViewState,
            xManuallyAdjusted: false,
          }
        : config.viewState,
    });
  };

  const toggleDragMode = () => {
    onConfigChange({
      ...config,
      dragMode: config.dragMode === 'pan' ? 'zoom' : 'pan',
    });
  };

  const toggleYMode = () => {
    if (config.yMode === 'auto') {
      const yScale = plotRef.current?.scales.y;
      const range =
        yScale?.min != null && yScale.max != null
          ? { min: yScale.min, max: yScale.max }
          : { min: -1, max: 1 };
      fixedYRangeRef.current = range;
      onConfigChange({
        ...config,
        yMode: 'fixed',
        fixedYRange: range,
      });
      return;
    }

    onConfigChange({
      ...config,
      yMode: 'auto',
      fixedYRange: null,
    });
  };

  const handleResetZoom = () => {
    const plot = plotRef.current;
    const data = dataRef.current;
    if (!plot || !data) return;

    xViewManuallyAdjustedRef.current = false;
    xLiveFollowSpanRef.current = null;
    const faceted = Boolean(xAxisChannelKey) || indexedTimeMode;
    const xs = getPrimaryXs(data, faceted);
    const minXSpan = xAxisChannelKey ? MIN_VALUE_X_SPAN : MIN_X_SPAN_S;
    const nextWindow = indexedTimeMode && indexedFullRangeRef.current
      ? indexedFullRangeRef.current
      : config.paused || xAxisChannelKey
        ? computeFullWindow(xs, minXSpan)
        : computeFollowWindow(xs, LIVE_WINDOW_S, minXSpan);

    const nextYRange = computeYRange(
      data,
      selectedKeysRef.current,
      hiddenKeysRef.current,
      nextWindow.min,
      nextWindow.max,
      faceted,
    );
    commitScaleRanges(plot, nextWindow, nextYRange);

    if (config.yMode === 'fixed') {
      fixedYRangeRef.current = nextYRange;
      onConfigChange({ ...config, fixedYRange: nextYRange });
    }
    updateCursorOverlay(plot);
  };

  const handleMessageChange = (messageName: string) => {
    setMessageMenuOpen(false);
    setSelectionError(null);
    viewRef.current.x = null;
    xViewManuallyAdjustedRef.current = false;
    xLiveFollowSpanRef.current = null;
    setCursorInfo(null);
    onConfigChange({
      ...config,
      selectedMessageName: messageName,
      xAxisChannelKey: '',
      viewState: {
        ...(config.viewState ?? EMPTY_PLOT_VIEW_STATE),
        x: null,
        xManuallyAdjusted: false,
      },
    });
  };

  const handleDecimalPlacesChange = (value: string) => {
    onConfigChange({
      ...config,
      decimalPlaces: normalizeDecimalPlaces(Number(value)),
    });
  };

  const commitMaxDataPoints = (input: HTMLInputElement) => {
    const nextMaxDataPoints = normalizeChannelSampleLimit(Number(input.value));
    input.value = String(nextMaxDataPoints);
    if (nextMaxDataPoints === maxDataPoints) return;

    onMaxDataPointsChange(nextMaxDataPoints);
  };

  const handleXAxisChange = (channelKey: string) => {
    viewRef.current.x = null;
    xViewManuallyAdjustedRef.current = false;
    xLiveFollowSpanRef.current = null;
    setCursorInfo(null);
    onConfigChange({
      ...config,
      xAxisChannelKey: channelKey,
      viewState: {
        ...(config.viewState ?? EMPTY_PLOT_VIEW_STATE),
        x: null,
        xManuallyAdjusted: false,
      },
    });
  };

  const toggleField = (channelKey: string) => {
    if (!selectedMessage) {
      setSelectionError('Select a message first.');
      return;
    }

    setSelectionError(null);
    const exists = config.selectedChannelKeys.includes(channelKey);
    onConfigChange({
      ...config,
      selectedChannelKeys: exists
        ? config.selectedChannelKeys.filter((key) => key !== channelKey)
        : [...config.selectedChannelKeys, channelKey],
      hiddenChannelKeys: exists
        ? hiddenChannelKeys.filter((key) => key !== channelKey)
        : hiddenChannelKeys,
    });
  };

  const removeField = (channelKey: string) => {
    onConfigChange({
      ...config,
      selectedChannelKeys: config.selectedChannelKeys.filter((key) => key !== channelKey),
      hiddenChannelKeys: hiddenChannelKeys.filter((key) => key !== channelKey),
    });
  };

  const toggleSeriesHidden = (channelKey: string) => {
    const isHidden = hiddenChannelKeys.includes(channelKey);
    onConfigChange({
      ...config,
      hiddenChannelKeys: isHidden
        ? hiddenChannelKeys.filter((key) => key !== channelKey)
        : [...hiddenChannelKeys, channelKey],
    });
  };

  const handleFieldStripWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const rawDelta =
      Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (rawDelta === 0) return;

    event.preventDefault();
    event.stopPropagation();
    if (container.scrollWidth <= container.clientWidth) return;

    const multiplier = event.deltaMode === 1
      ? 16
      : event.deltaMode === 2
        ? container.clientWidth
        : 1;
    container.scrollBy({
      left: rawDelta * multiplier,
      behavior: 'smooth',
    });
  };

  const resizeRef = useRef({ startY: 0, startHeight: 0 });
  const handleResizeMouseDown = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();

    resizeRef.current = {
      startY: event.clientY,
      startHeight: config.height,
    };

    const handleMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.clientY - resizeRef.current.startY;
      const nextHeight = Math.max(MIN_CHART_HEIGHT, resizeRef.current.startHeight + delta);
      const wrapper = wrapperRef.current;
      const plot = plotRef.current;

      if (wrapper) wrapper.style.height = `${nextHeight}px`;
      if (plot) plot.setSize({ width: plot.width, height: nextHeight });
    };

    const handleUp = (upEvent: MouseEvent) => {
      const delta = upEvent.clientY - resizeRef.current.startY;
      const nextHeight = Math.max(MIN_CHART_HEIGHT, resizeRef.current.startHeight + delta);
      onConfigChange({
        ...config,
        height: nextHeight,
      });
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  const containerWidth = cursorInfo?.containerWidth ?? 480;
  const tooltipMaxWidth = Math.max(0, containerWidth - 24);
  const gap = 24;
  const tooltipLeft = cursorInfo
    ? cursorInfo.left + tooltipWidth + gap > containerWidth
      ? Math.max(0, cursorInfo.left - tooltipWidth - gap)
      : cursorInfo.left + gap
    : 0;
  const tooltipTop = cursorInfo?.top ?? 0;

  return (
    <div className="border-b border-slate-800">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-[10px]">
        {config.title && (
          <span
            className="max-w-32 shrink-0 truncate font-semibold text-slate-300"
            title={config.title}
          >
            {config.title}
          </span>
        )}

        <div
          ref={messageMenuRef}
          className={`relative w-40 min-w-0 shrink-0 ${messageMenuOpen ? 'z-40' : ''}`}
        >
          <button
            type="button"
            onClick={() => setMessageMenuOpen((open) => !open)}
            aria-haspopup="listbox"
            aria-expanded={messageMenuOpen}
            title={config.selectedMessageName || 'Select message'}
            className="flex h-7 w-full min-w-0 items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 font-mono text-[11px] text-slate-200 outline-none transition-colors hover:border-slate-600 focus-visible:border-emerald-500"
          >
            <span className="min-w-0 flex-1 truncate text-left">
              {selectedMessage?.displayName ?? 'Select message...'}
            </span>
            <ChevronDown
              size={12}
              className={`shrink-0 text-slate-500 transition-transform ${
                messageMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {messageMenuOpen && (
            <div
              role="listbox"
              className="absolute left-0 top-8 w-56 overflow-hidden rounded border border-slate-700 bg-slate-950 shadow-xl shadow-black/40"
            >
              <div className="plot-scrollbar max-h-[28rem] overflow-y-auto overscroll-contain">
                <button
                  type="button"
                  role="option"
                  aria-selected={config.selectedMessageName === ''}
                  onClick={() => handleMessageChange('')}
                  className={`flex w-full items-center gap-1.5 px-2 py-0.5 text-left font-mono text-[11px] transition-colors ${
                    config.selectedMessageName === ''
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-500 hover:bg-slate-900 hover:text-slate-200'
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate">Select message...</span>
                  {config.selectedMessageName === '' && <Check size={12} />}
                </button>
                {messageOptions.map((message) => {
                  const selected = message.messageName === config.selectedMessageName;
                  return (
                    <button
                      key={message.messageName}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleMessageChange(message.messageName)}
                      title={message.displayName}
                      className={`flex w-full items-center gap-1.5 px-2 py-0.5 text-left font-mono text-[11px] transition-colors ${
                        selected
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {message.displayName}
                      </span>
                      {selected && <Check size={12} className="shrink-0 text-cyan-300" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div
          onWheel={handleFieldStripWheel}
          className="plot-scrollbar-horizontal min-w-64 flex-[1_1_20rem] overflow-x-auto overflow-y-hidden overscroll-x-contain overscroll-y-none whitespace-nowrap"
        >
          <div className="flex min-w-max items-center gap-1">
            {selectedMessage ? (
              selectableFields.map((field) => {
                const checked = config.selectedChannelKeys.includes(field.channelKey);
                return (
                  <button
                    key={field.channelKey}
                    type="button"
                    onClick={() => toggleField(field.channelKey)}
                    className={`inline-flex h-7 items-center rounded px-2 text-[10px] transition-colors ${
                      checked
                        ? 'bg-cyan-900/50 text-cyan-200'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {field.displayName}
                    {field.unit && <span className="ml-1 text-slate-500">{field.unit}</span>}
                  </button>
                );
              })
            ) : (
              <span className="text-slate-600">Select a message, then add fields.</span>
            )}
          </div>
        </div>

        <select
          value={xAxisChannelKey}
          onChange={(event) => handleXAxisChange(event.target.value)}
          className="h-7 w-28 min-w-0 shrink-0 rounded border border-slate-700 bg-slate-800 px-1.5 font-mono text-[10px] text-slate-300 outline-none"
          title={xAxisField ? `X axis: ${xAxisField.displayName}` : 'X axis: Time'}
        >
          <option value="">X: Time</option>
          {selectableFields.map((field) => (
            <option key={field.channelKey} value={field.channelKey}>
              {field.displayName}{field.unit ? ` (${field.unit})` : ''}
            </option>
          ))}
        </select>

        {selectionError && <span className="text-amber-300">{selectionError}</span>}
        {indexedQueryError && (
          <span className="max-w-40 truncate text-red-300" title={indexedQueryError}>
            Plot query failed
          </span>
        )}

        {indexedTimeMode ? (
          <span
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
            title={`${indexedSampleCountTitle}\nRendered / visible / total source samples`}
          >
            <span>Pts</span>
            <span className="font-mono tabular-nums text-slate-300">
              {indexedCountLabel('returnedSampleCount')}
            </span>
            <span>/</span>
            <span className="font-mono tabular-nums text-slate-400">
              {indexedCountLabel('visibleSampleCount')}
            </span>
            <span>/</span>
            <span className="font-mono tabular-nums text-slate-500">
              {indexedCountLabel('totalSampleCount')}
            </span>
            {indexedQueryLoading && <span className="text-cyan-300">…</span>}
          </span>
        ) : (
          <label
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
            title={`${sampleCountTitle}\nMaximum plotted points per field`}
          >
            <span>Pts</span>
            <span className="font-mono tabular-nums text-slate-300">{sampleCountLabel}</span>
            <span>/</span>
            <input
              key={maxDataPoints}
              type="number"
              min={MIN_SAMPLES_PER_CHANNEL}
              max={MAX_SAMPLES_PER_CHANNEL}
              step={100}
              defaultValue={maxDataPoints}
              onBlur={(event) => commitMaxDataPoints(event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              className="h-5 w-20 appearance-none rounded border border-slate-700 bg-slate-950 px-1 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              aria-label="Maximum plotted points per field"
            />
          </label>
        )}

        <label
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-slate-800 px-1.5 text-slate-500"
          title="Displayed decimal places"
        >
          <span>Dec</span>
          <input
            type="number"
            min={0}
            max={MAX_DECIMAL_PLACES}
            step={1}
            value={decimalPlaces}
            onChange={(event) => handleDecimalPlacesChange(event.target.value)}
            className="h-5 w-7 appearance-none rounded border border-slate-700 bg-slate-950 px-0.5 text-center font-mono text-[10px] text-slate-200 outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
        <button
          type="button"
          onClick={handleResetZoom}
          className="rounded px-1 text-slate-500 transition-colors hover:text-slate-300"
          title="Reset view"
        >
          ↺
        </button>
        <button
          type="button"
          onClick={toggleDragMode}
          className={`rounded px-1 ${
            config.dragMode === 'pan' ? 'text-cyan-400' : 'text-slate-500'
          }`}
          title={config.dragMode === 'pan' ? 'Pan mode' : 'Zoom mode'}
        >
          {config.dragMode === 'pan' ? <Move size={12} /> : <ZoomIn size={12} />}
        </button>
        <button
          type="button"
          onClick={toggleYMode}
          className={`w-9 rounded px-1 text-center ${
            config.yMode === 'auto' ? 'bg-cyan-900/40 text-cyan-300' : 'text-slate-500'
          }`}
          title="Toggle Y axis mode"
        >
          {config.yMode === 'auto' ? 'Auto' : 'Fix'}
        </button>
        <button
          type="button"
          onClick={togglePause}
          disabled={indexedHlog}
          className={`rounded px-1 ${
            indexedHlog
              ? 'cursor-not-allowed text-slate-700'
              : config.paused
                ? 'bg-amber-900/40 text-amber-300'
                : 'text-slate-500'
          }`}
          title={
            indexedHlog
              ? 'File plots query a fixed indexed source'
              : config.paused
                ? 'Resume live plotting'
                : 'Pause plotting'
          }
        >
          {config.paused ? <Play size={12} /> : <Pause size={12} />}
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="rounded px-1 text-slate-600 transition-colors hover:text-red-400"
          title="Remove chart"
        >
          <Trash2 size={12} />
        </button>
      </div>

      <div
        ref={wrapperRef}
        className="relative overflow-hidden bg-slate-950"
        style={{ height: config.height }}
      >
        <div ref={plotHostRef} className="uplot-dark" />

        {selectedFieldOptions.length > 0 && (
          <div
            className="absolute top-2 z-10 flex max-w-[72%] flex-wrap gap-x-3 gap-y-1 rounded bg-slate-950/80 px-2 py-1 backdrop-blur-sm"
            style={{
              left: `calc(var(--plot-y-axis-size, ${Y_AXIS_SIZE}px) + ${OVERLAY_GAP}px)`,
            }}
          >
            {selectedFieldOptions.map((field, index) => {
              const hidden = hiddenKeySet.has(field.channelKey);
              return (
                <div key={field.channelKey} className="inline-flex items-center gap-1 text-[10px] font-mono">
                  <button
                    type="button"
                    onClick={() => toggleSeriesHidden(field.channelKey)}
                    className={`inline-flex items-center gap-1 transition-colors ${
                      hidden ? 'text-slate-500' : 'text-slate-300'
                    }`}
                    title={hidden ? 'Show series' : 'Hide series'}
                  >
                    <span
                      className="inline-block h-0.5 w-4 rounded"
                      style={{
                        backgroundColor:
                          plotTheme.series[index % plotTheme.series.length],
                        opacity: hidden ? 0.35 : 1,
                      }}
                    />
                    <span className={hidden ? 'line-through opacity-60' : ''}>
                      {field.displayName}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeField(field.channelKey)}
                    className="text-slate-500 transition-colors hover:text-red-400"
                    title="Remove field"
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {cursorInfo?.values.map((entry) => (
          <span
            key={`cursor-marker-${entry.key}`}
            className="pointer-events-none absolute z-20 block h-1.5 w-1.5 rounded-full shadow-sm"
            style={{
              left: entry.markerLeft,
              top: entry.markerTop,
              backgroundColor: entry.color,
              transform: 'translate(-50%, -50%)',
            }}
          />
        ))}

        {cursorInfo && (
          <div
            ref={tooltipRef}
            className="pointer-events-none absolute z-10 box-border flex w-max flex-wrap items-center gap-3 whitespace-nowrap rounded border border-slate-600 bg-slate-900/95 px-2 py-1 font-mono text-[10px] shadow-lg"
            style={{ left: tooltipLeft, top: tooltipTop, maxWidth: tooltipMaxWidth }}
          >
            <span
              className="shrink-0 text-right text-slate-400 tabular-nums"
              style={{ minWidth: `${cursorInfo.timeWidthCh}ch` }}
            >
              {xAxisField ? 'x=' : 't='}
              {fmtNumber(cursorInfo.x, decimalPlaces)}
              {xAxisField?.unit ?? (xAxisField ? '' : 's')}
            </span>
            {cursorInfo.values.map((entry) => (
              <span
                key={entry.key}
                className="grid shrink-0 items-center gap-1 text-slate-300"
                style={{
                  gridTemplateColumns: `0.75rem ${entry.labelWidthCh}ch ${entry.valueWidthCh}ch`,
                }}
              >
                <span
                  className="inline-block h-0.5 w-3 shrink-0 rounded"
                  style={{ backgroundColor: entry.color }}
                />
                <span>{entry.label}=</span>
                <span className="text-right tabular-nums">
                  {fmtNumber(entry.value, decimalPlaces)}{entry.unit ?? ''}
                </span>
              </span>
            ))}
          </div>
        )}

        {selectedFieldOptions.length === 0 && config.selectedMessageName === '' && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            Select a message to start plotting.
          </div>
        )}

        {selectedFieldOptions.length === 0 && config.selectedMessageName !== '' && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            Select one or more fields from the chosen message.
          </div>
        )}

        {selectedFieldOptions.length > 0 && !hasSamples && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            {indexedQueryError
              ? 'Unable to read indexed HLOG plot data.'
              : indexedTimeMode
                ? 'Loading indexed HLOG samples for this view...'
                : 'Waiting for numeric samples from the selected fields.'}
          </div>
        )}
      </div>

      <div
        onMouseDown={handleResizeMouseDown}
        className="h-[3px] cursor-row-resize bg-slate-800 transition-colors hover:bg-emerald-600"
      />
    </div>
  );
}
