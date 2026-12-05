/**
 * Level of detail for drawing time-ordered series. Every source sample stays in the
 * plotted arrays, cursor values and statistics; only the drawn polyline changes. When
 * a view puts more than DETAIL_SAMPLES_PER_COLUMN samples into a pixel column, the
 * polyline keeps that column's first, lowest, highest and last sample in source order.
 * The segments between columns are then the actual neighbouring samples and each column
 * still spans its exact minimum and maximum, so the rasterized curve matches drawing every
 * segment, while the work per frame depends on the chart width instead of the sample count.
 */

type Values = readonly (number | null)[];

/** Above this many samples per pixel column, draw column extremes instead of every segment. */
export const DETAIL_SAMPLES_PER_COLUMN = 4;
const FANOUT = 8;
const NONE = 0xffffffff;
/** Shorter ranges are scanned directly rather than building an index for them. */
const DIRECT_SCAN_LIMIT = 4096;

interface ExtremeLevel {
  /** Samples per block. */
  size: number;
  /** Index of each block's lowest and highest drawable value, or NONE. */
  min: Uint32Array;
  max: Uint32Array;
}

interface SeriesExtremes {
  levels: ExtremeLevel[];
  /** NaN values: explicit gaps, which always break a line. */
  gaps: Uint32Array;
  /** Every value that cannot be drawn (NaN, null, ±Infinity); these break unspanned lines. */
  undrawable: Uint32Array;
}

const extremesCache = new WeakMap<Values, SeriesExtremes>();

const drawable = (value: number | null) => value !== null && Number.isFinite(value);

export function lowerBound(values: ArrayLike<number>, value: number, upper = false, start = 0, end = values.length): number {
  let low = start;
  let high = end;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (values[mid] < value || (upper && values[mid] === value)) low = mid + 1;
    else high = mid;
  }
  return low;
}

function lower(values: Values, current: number, candidate: number): number {
  if (candidate === NONE) return current;
  return current === NONE || (values[candidate] as number) < (values[current] as number) ? candidate : current;
}

function higher(values: Values, current: number, candidate: number): number {
  if (candidate === NONE) return current;
  return current === NONE || (values[candidate] as number) > (values[current] as number) ? candidate : current;
}

/** Block extremes at FANOUT^1, FANOUT^2, ... samples, built once per plotted array. */
function seriesExtremes(values: Values): SeriesExtremes {
  const cached = extremesCache.get(values);
  if (cached) return cached;
  const gaps: number[] = [];
  const undrawable: number[] = [];
  const blocks = Math.ceil(values.length / FANOUT);
  let level: ExtremeLevel = { size: FANOUT, min: new Uint32Array(blocks), max: new Uint32Array(blocks) };
  for (let block = 0; block < blocks; block += 1) {
    let low = NONE;
    let high = NONE;
    const end = Math.min(values.length, (block + 1) * FANOUT);
    for (let index = block * FANOUT; index < end; index += 1) {
      const value = values[index];
      if (value === null || !Number.isFinite(value)) {
        undrawable.push(index);
        if (Number.isNaN(value)) gaps.push(index);
        continue;
      }
      if (low === NONE || value < (values[low] as number)) low = index;
      if (high === NONE || value > (values[high] as number)) high = index;
    }
    level.min[block] = low;
    level.max[block] = high;
  }
  const levels = [level];
  while (level.min.length > 1) {
    const children = level;
    const count = Math.ceil(children.min.length / FANOUT);
    level = { size: children.size * FANOUT, min: new Uint32Array(count), max: new Uint32Array(count) };
    for (let block = 0; block < count; block += 1) {
      let low = NONE;
      let high = NONE;
      const end = Math.min(children.min.length, (block + 1) * FANOUT);
      for (let child = block * FANOUT; child < end; child += 1) {
        low = lower(values, low, children.min[child]);
        high = higher(values, high, children.max[child]);
      }
      level.min[block] = low;
      level.max[block] = high;
    }
    levels.push(level);
  }
  const extremes = { levels, gaps: Uint32Array.from(gaps), undrawable: Uint32Array.from(undrawable) };
  extremesCache.set(values, extremes);
  return extremes;
}

/** Indices of the lowest and highest drawable values in [first, last), or NONE. */
function extremeIndices(values: Values, levels: readonly ExtremeLevel[], first: number, last: number): [number, number] {
  let low = NONE;
  let high = NONE;
  let index = first;
  while (index < last) {
    // The largest aligned block that starts here and ends inside the range.
    let level = -1;
    while (level + 1 < levels.length) {
      const size = levels[level + 1].size;
      if (index % size !== 0 || index + size > last) break;
      level += 1;
    }
    if (level < 0) {
      if (drawable(values[index])) {
        low = lower(values, low, index);
        high = higher(values, high, index);
      }
      index += 1;
      continue;
    }
    const { size, min, max } = levels[level];
    low = lower(values, low, min[index / size]);
    high = higher(values, high, max[index / size]);
    index += size;
  }
  return [low, high];
}

/** The lowest and highest finite values at indices [first, last), or null if there are none. */
export function rangeExtent(values: Values, first = 0, last = values.length): { min: number; max: number; } | null {
  const levels = last - first > DIRECT_SCAN_LIMIT ? seriesExtremes(values).levels : [];
  const [low, high] = extremeIndices(values, levels, first, last);
  if (low === NONE) return null;
  return { min: values[low] as number, max: values[high] as number };
}

/** First, lowest, highest and last drawable samples of [first, last), in source order. */
function appendExtremes(points: number[], values: Values, levels: readonly ExtremeLevel[], first: number, last: number): void {
  if (first >= last) return;
  const [low, high] = extremeIndices(values, levels, first, last);
  if (low === NONE) return;
  let head = first;
  while (!drawable(values[head])) head += 1;
  let tail = last - 1;
  while (!drawable(values[tail])) tail -= 1;
  for (const index of [head, Math.min(low, high), Math.max(low, high), tail]) {
    if (points[points.length - 1] !== index) points.push(index);
  }
}

/**
 * Source indices to draw, in order, for the view [xMin, xMax] across `columns` pixel
 * columns, with one neighbour on each side so lines leave the view correctly. A view
 * with few samples per column returns every index. Otherwise each column contributes its
 * extremes; a line break inside a column is returned as its own index (an undrawable
 * value), so consumers break the line exactly as they would for the full series.
 */
export function visiblePoints(
  xs: readonly number[],
  ys: Values,
  xMin: number,
  xMax: number,
  columns: number,
  spanGaps: boolean,
): number[] {
  const count = Math.min(xs.length, ys.length);
  const inside = lowerBound(xs, xMin, false, 0, count);
  const after = lowerBound(xs, xMax, true, inside, count);
  const first = Math.max(0, inside - 1);
  const end = Math.min(count, after + 1);
  const width = Math.floor(columns);
  const points: number[] = [];
  if (width < 1 || !(xMax > xMin) || end - first <= DETAIL_SAMPLES_PER_COLUMN * width) {
    for (let index = first; index < end; index += 1) points.push(index);
    return points;
  }

  const extremes = seriesExtremes(ys);
  const breaks = spanGaps ? extremes.gaps : extremes.undrawable;
  for (let index = first; index < inside; index += 1) points.push(index);
  const columnSpan = (xMax - xMin) / width;
  let start = inside;
  for (let column = 1; column <= width && start < after; column += 1) {
    const stop = column === width ? after : lowerBound(xs, xMin + column * columnSpan, false, start, after);
    let from = start;
    for (let gap = lowerBound(breaks, start); gap < breaks.length && breaks[gap] < stop; gap += 1) {
      appendExtremes(points, ys, extremes.levels, from, breaks[gap]);
      points.push(breaks[gap]);
      from = breaks[gap] + 1;
    }
    appendExtremes(points, ys, extremes.levels, from, stop);
    start = stop;
  }
  for (let index = after; index < end; index += 1) points.push(index);
  return points;
}
