/**
 * Level of detail and X queries for curves whose X channel is not ordered (custom X).
 * Every sample stays in the plotted arrays; only what is drawn, and how queries find
 * samples, changes.
 *
 * Drawing walks blocks of consecutive samples with their bounding boxes. A block without
 * line breaks that lies entirely outside the view, or fits inside one pixel, is drawn from
 * its first to its last sample: that segment stays inside the same box as the segments it
 * replaces, so it is either invisible or covers the same pixel. Consecutive drawn samples
 * in one pixel, or all beyond the same edge of the view, are merged the same way. Entry and exit segments are always the actual
 * neighbouring samples, so a trajectory is drawn as before at a fraction of the work.
 *
 * X queries (Auto Y over the visible X range, nearest sample under the cursor) use
 * buckets of samples sorted by X instead of scanning every sample.
 */
import { DETAIL_SAMPLES_PER_COLUMN } from './lineDetail';

type Values = readonly (number | null)[];

export interface XyView {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  /** Plot area in device pixels. */
  width: number;
  height: number;
}

const LEAF = 16;
const FANOUT = 8;
/** Blocks further outside the view than this cannot reach the drawn strokes. */
const MARGIN_PIXELS = 4;
/** After walking this many samples, a selection that keeps more than half of them is abandoned. */
const KEEP_ALL_AFTER = 65_536;
/** Shorter series are scanned directly rather than building an index for them. */
const DIRECT_SCAN_LIMIT = 4096;
const POINTS_PER_BUCKET = 32;
const MAX_BUCKETS = 65_536;
/** Block flags: a NaN Y always breaks a line; other undrawable values break unspanned lines. */
const NAN_GAP = 1;
const HOLE = 2;

const drawable = (x: number, y: number | null) => y !== null && Number.isFinite(x) && Number.isFinite(y);

interface BlockLevel {
  /** Samples per block. */
  size: number;
  /** Bounding box of each block's drawable samples; empty blocks have min > max. */
  minX: Float64Array;
  maxX: Float64Array;
  minY: Float64Array;
  maxY: Float64Array;
  flags: Uint8Array;
}

interface Cached<T> { xs: readonly number[]; value: T; }

const blockCache = new WeakMap<Values, Cached<BlockLevel[]>>();
const bucketCache = new WeakMap<Values, Cached<XBuckets>>();

function blockLevel(size: number, count: number): BlockLevel {
  return {
    size,
    minX: new Float64Array(count).fill(Infinity),
    maxX: new Float64Array(count).fill(-Infinity),
    minY: new Float64Array(count).fill(Infinity),
    maxY: new Float64Array(count).fill(-Infinity),
    flags: new Uint8Array(count),
  };
}

/** Bounding boxes of LEAF, LEAF·FANOUT, ... consecutive samples, built once per array pair. */
function sampleBlocks(xs: readonly number[], ys: Values): BlockLevel[] {
  const cached = blockCache.get(ys);
  if (cached?.xs === xs) return cached.value;
  const count = Math.min(xs.length, ys.length);
  let level = blockLevel(LEAF, Math.ceil(count / LEAF));
  for (let block = 0; block < level.flags.length; block += 1) {
    const end = Math.min(count, (block + 1) * LEAF);
    for (let index = block * LEAF; index < end; index += 1) {
      const x = xs[index];
      const y = ys[index];
      if (y === null || !Number.isFinite(x) || !Number.isFinite(y)) {
        level.flags[block] |= Number.isNaN(y) ? NAN_GAP : HOLE;
        continue;
      }
      if (x < level.minX[block]) level.minX[block] = x;
      if (x > level.maxX[block]) level.maxX[block] = x;
      if (y < level.minY[block]) level.minY[block] = y;
      if (y > level.maxY[block]) level.maxY[block] = y;
    }
  }
  const levels = [level];
  while (level.flags.length > 1) {
    const children = level;
    level = blockLevel(children.size * FANOUT, Math.ceil(children.flags.length / FANOUT));
    for (let child = 0; child < children.flags.length; child += 1) {
      const block = Math.floor(child / FANOUT);
      level.minX[block] = Math.min(level.minX[block], children.minX[child]);
      level.maxX[block] = Math.max(level.maxX[block], children.maxX[child]);
      level.minY[block] = Math.min(level.minY[block], children.minY[child]);
      level.maxY[block] = Math.max(level.maxY[block], children.maxY[child]);
      level.flags[block] |= children.flags[child];
    }
    levels.push(level);
  }
  blockCache.set(ys, { xs, value: levels });
  return levels;
}

/**
 * Walks the block levels in source order and keeps the samples to draw for one view.
 * The walk's state lives on this object rather than in closures, and kept indices go to a
 * typed array: this runs per sample on every zoom frame of a dense series.
 */
class XySelection {
  /** Set once the selection keeps most samples anyway. */
  keepAll = false;
  private points = new Uint32Array(4096);
  private length = 0;
  // The last drawn samples form a run whose segments stay inside one pixel, or beyond one
  // edge of the view (their shared outcode bits); only its first and last are kept.
  private runX = 0;
  private runY = 0;
  private runOutside = 0;
  private runLength = 0;
  private readonly xs: readonly number[];
  private readonly ys: Values;
  private readonly levels: BlockLevel[];
  private readonly count: number;
  private readonly spanGaps: boolean;
  private readonly breaking: number;
  private readonly xMin: number;
  private readonly yMin: number;
  private readonly pixelX: number;
  private readonly pixelY: number;
  /** The view plus a margin: blocks beyond it cannot reach the drawn strokes. */
  private readonly left: number;
  private readonly right: number;
  private readonly bottom: number;
  private readonly top: number;

  constructor(xs: readonly number[], ys: Values, view: XyView, pixelX: number, pixelY: number, spanGaps: boolean) {
    this.xs = xs;
    this.ys = ys;
    this.levels = sampleBlocks(xs, ys);
    this.count = Math.min(xs.length, ys.length);
    this.spanGaps = spanGaps;
    this.breaking = spanGaps ? NAN_GAP : NAN_GAP | HOLE;
    this.xMin = view.xMin;
    this.yMin = view.yMin;
    this.pixelX = pixelX;
    this.pixelY = pixelY;
    this.left = view.xMin - MARGIN_PIXELS * pixelX;
    this.right = view.xMax + MARGIN_PIXELS * pixelX;
    this.bottom = view.yMin - MARGIN_PIXELS * pixelY;
    this.top = view.yMax + MARGIN_PIXELS * pixelY;
  }

  run(): Uint32Array | null {
    const root = this.levels.length - 1;
    for (let block = 0; block < this.levels[root].flags.length && !this.keepAll; block += 1) this.visit(root, block);
    return this.keepAll ? null : this.points.subarray(0, this.length);
  }

  private push(index: number): void {
    if (this.length === this.points.length) {
      const grown = new Uint32Array(this.points.length * 2);
      grown.set(this.points);
      this.points = grown;
    }
    this.points[this.length++] = index;
  }

  private draw(index: number): void {
    const x = this.xs[index];
    const y = this.ys[index] as number;
    const outside = (x < this.left ? 1 : x > this.right ? 2 : 0) | (y < this.bottom ? 4 : y > this.top ? 8 : 0);
    const cellX = Math.floor((x - this.xMin) / this.pixelX);
    const cellY = Math.floor((y - this.yMin) / this.pixelY);
    const sameSide = (this.runOutside & outside) !== 0;
    const samePixel = this.runOutside === 0 && outside === 0 && cellX === this.runX && cellY === this.runY;
    if (this.runLength > 0 && (sameSide || samePixel)) {
      this.runOutside &= outside;
      if (this.runLength > 1) this.points[this.length - 1] = index;
      else this.push(index);
      this.runLength = 2;
      return;
    }
    this.push(index);
    this.runX = cellX;
    this.runY = cellY;
    this.runOutside = outside;
    this.runLength = 1;
  }

  private drawAll(first: number, last: number): void {
    const { xs, ys } = this;
    for (let index = first; index < last; index += 1) {
      const y = ys[index];
      if (drawable(xs[index], y)) {
        this.draw(index);
      } else if (!this.spanGaps || Number.isNaN(y)) {
        this.push(index);
        this.runLength = 0;
      }
    }
  }

  private drawEnds(first: number, last: number): void {
    const { xs, ys } = this;
    let head = first;
    while (!drawable(xs[head], ys[head])) head += 1;
    let tail = last - 1;
    while (!drawable(xs[tail], ys[tail])) tail -= 1;
    this.draw(head);
    if (tail !== head) this.draw(tail);
  }

  private visit(depth: number, block: number): void {
    const level = this.levels[depth];
    const first = block * level.size;
    const last = Math.min(this.count, first + level.size);
    if (!(level.flags[block] & this.breaking)) {
      const minX = level.minX[block];
      const maxX = level.maxX[block];
      if (minX > maxX) return;
      const minY = level.minY[block];
      const maxY = level.maxY[block];
      const outside = maxX < this.left || minX > this.right || maxY < this.bottom || minY > this.top;
      const withinPixel = maxX - minX < this.pixelX && maxY - minY < this.pixelY;
      if (outside || withinPixel) {
        this.drawEnds(first, last);
        return;
      }
    }
    if (depth === 0) {
      this.drawAll(first, last);
      if (last >= KEEP_ALL_AFTER && this.length * 2 > last) this.keepAll = true;
      return;
    }
    const children = Math.min(this.levels[depth - 1].flags.length, (block + 1) * FANOUT);
    for (let child = block * FANOUT; child < children && !this.keepAll; child += 1) this.visit(depth - 1, child);
  }
}

/**
 * Source indices to draw, in order, for `view`. Undrawable samples that break the line
 * are returned as their own indices, so consumers break exactly where the full series does.
 *
 * Null means draw every sample, which is always exact: for series with few samples per
 * pixel, invalid views, and views where most samples remain anyway, such as a noise cloud
 * zoomed until nearly every segment crosses the view. Callers can then keep one buffer
 * for every such view instead of packing nearly the whole series again for each one.
 * Drawing every sample is not cheaper in general: the GPU only skips the fragments of
 * pixels a curve already covers fully, and sub-pixel segments piling up where nothing
 * crosses (a vehicle at rest) are still blended one by one.
 */
export function visibleXyPoints(xs: readonly number[], ys: Values, view: XyView, spanGaps: boolean): Uint32Array | null {
  const count = Math.min(xs.length, ys.length);
  const width = Math.floor(view.width);
  const pixelX = (view.xMax - view.xMin) / width;
  const pixelY = (view.yMax - view.yMin) / Math.floor(view.height);
  if (count <= DETAIL_SAMPLES_PER_COLUMN * width || !(pixelX > 0 && pixelY > 0 && pixelX < Infinity && pixelY < Infinity)) return null;
  return new XySelection(xs, ys, view, pixelX, pixelY, spanGaps).run();
}

/** Drawable samples grouped by X: bucket k holds `order[offsets[k]]..order[offsets[k + 1] - 1]` in source order. */
interface XBuckets {
  min: number;
  max: number;
  span: number;
  count: number;
  offsets: Uint32Array;
  order: Uint32Array;
  minX: Float64Array;
  maxX: Float64Array;
  minY: Float64Array;
  maxY: Float64Array;
}

/** Monotonic in x, so a sample in a bucket strictly between two others lies strictly between their X values. */
function bucketOf(buckets: XBuckets, x: number): number {
  if (buckets.span <= 0) return 0;
  const bucket = Math.floor((x - buckets.min) / buckets.span * buckets.count);
  return bucket < 0 ? 0 : bucket >= buckets.count ? buckets.count - 1 : bucket;
}

function xBuckets(xs: readonly number[], ys: Values): XBuckets {
  const cached = bucketCache.get(ys);
  if (cached?.xs === xs) return cached.value;
  const count = Math.min(xs.length, ys.length);
  let min = Infinity;
  let max = -Infinity;
  let points = 0;
  for (let index = 0; index < count; index += 1) {
    const x = xs[index];
    if (!drawable(x, ys[index])) continue;
    if (x < min) min = x;
    if (x > max) max = x;
    points += 1;
  }
  const bucketCount = points === 0 ? 0 : max > min ? Math.min(MAX_BUCKETS, Math.ceil(points / POINTS_PER_BUCKET)) : 1;
  const buckets: XBuckets = {
    min, max, span: max - min, count: bucketCount,
    offsets: new Uint32Array(bucketCount + 1), order: new Uint32Array(points),
    minX: new Float64Array(bucketCount).fill(Infinity), maxX: new Float64Array(bucketCount).fill(-Infinity),
    minY: new Float64Array(bucketCount).fill(Infinity), maxY: new Float64Array(bucketCount).fill(-Infinity),
  };
  for (let index = 0; index < count; index += 1) {
    const x = xs[index];
    const y = ys[index];
    if (y === null || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const bucket = bucketOf(buckets, x);
    buckets.offsets[bucket + 1] += 1;
    if (x < buckets.minX[bucket]) buckets.minX[bucket] = x;
    if (x > buckets.maxX[bucket]) buckets.maxX[bucket] = x;
    if (y < buckets.minY[bucket]) buckets.minY[bucket] = y;
    if (y > buckets.maxY[bucket]) buckets.maxY[bucket] = y;
  }
  for (let bucket = 0; bucket < bucketCount; bucket += 1) buckets.offsets[bucket + 1] += buckets.offsets[bucket];
  const next = buckets.offsets.slice(0, bucketCount);
  for (let index = 0; index < count; index += 1) {
    if (drawable(xs[index], ys[index])) buckets.order[next[bucketOf(buckets, xs[index])]++] = index;
  }
  bucketCache.set(ys, { xs, value: buckets });
  return buckets;
}

/** The lowest and highest drawable Y of samples with X in [xMin, xMax], or null. */
export function xyRangeExtent(xs: readonly number[], ys: Values, xMin: number, xMax: number): { min: number; max: number; } | null {
  let min = Infinity;
  let max = -Infinity;
  const include = (index: number) => {
    const x = xs[index];
    const y = ys[index];
    if (y === null || !Number.isFinite(x) || !Number.isFinite(y) || x < xMin || x > xMax) return;
    if (y < min) min = y;
    if (y > max) max = y;
  };
  const count = Math.min(xs.length, ys.length);
  if (count <= DIRECT_SCAN_LIMIT) {
    for (let index = 0; index < count; index += 1) include(index);
  } else {
    const buckets = xBuckets(xs, ys);
    if (buckets.count && xMax >= buckets.min && xMin <= buckets.max) {
      const first = bucketOf(buckets, xMin);
      const last = bucketOf(buckets, xMax);
      for (const edge of first === last ? [first] : [first, last]) {
        for (let position = buckets.offsets[edge]; position < buckets.offsets[edge + 1]; position += 1) include(buckets.order[position]);
      }
      for (let bucket = first + 1; bucket < last; bucket += 1) {
        if (buckets.minY[bucket] < min) min = buckets.minY[bucket];
        if (buckets.maxY[bucket] > max) max = buckets.maxY[bucket];
      }
    }
  }
  return min <= max ? { min, max } : null;
}

/** The drawable sample whose X is nearest to `x`; the earliest one when several are equally near. */
export function nearestXyPoint(xs: readonly number[], ys: Values, x: number): { x: number; value: number; } | null {
  if (!Number.isFinite(x)) return null;
  let nearest = -1;
  let nearestDistance = Infinity;
  const consider = (index: number) => {
    const distance = Math.abs(xs[index] - x);
    if (distance < nearestDistance || (distance === nearestDistance && index < nearest)) {
      nearest = index;
      nearestDistance = distance;
    }
  };
  const count = Math.min(xs.length, ys.length);
  if (count <= DIRECT_SCAN_LIMIT) {
    for (let index = 0; index < count; index += 1) if (drawable(xs[index], ys[index])) consider(index);
  } else {
    const buckets = xBuckets(xs, ys);
    const scan = (bucket: number) => {
      for (let position = buckets.offsets[bucket]; position < buckets.offsets[bucket + 1]; position += 1) consider(buckets.order[position]);
    };
    const empty = (bucket: number) => buckets.offsets[bucket] === buckets.offsets[bucket + 1];
    const home = bucketOf(buckets, x);
    if (buckets.count) scan(home);
    // Buckets further from `x` hold only samples further away, so stop once both sides are beyond the best.
    let left = home - 1;
    let right = home + 1;
    while (buckets.count) {
      while (left >= 0 && empty(left)) left -= 1;
      while (right < buckets.count && empty(right)) right += 1;
      const leftDistance = left >= 0 ? Math.max(0, x - buckets.maxX[left]) : Infinity;
      const rightDistance = right < buckets.count ? Math.max(0, buckets.minX[right] - x) : Infinity;
      const closest = Math.min(leftDistance, rightDistance);
      if (closest === Infinity || closest > nearestDistance) break;
      if (leftDistance <= rightDistance) scan(left--);
      else scan(right++);
    }
  }
  return nearest < 0 ? null : { x: xs[nearest], value: ys[nearest] as number };
}
