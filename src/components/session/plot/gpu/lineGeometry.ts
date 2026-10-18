export interface LineRun { first: number; count: number; }

export interface LineGeometry {
  origin: [number, number];
  extent: [number, number];
  count: number;
  // Dense series use the original X indices directly.
  indices: Uint32Array | null;
  runs: LineRun[];
}

/** Split a relative coordinate before uploading it; raw samples stay Float64. */
export function splitCoordinate(value: number): [number, number] {
  const high = Math.fround(value);
  if (!Number.isFinite(high)) throw new Error('Coordinate range exceeds WebGL precision.');
  return [high, Math.fround(value - high)];
}

export function packLine(xs: number[], ys: (number | null)[], spanGaps: boolean): LineGeometry & { vertices: Float32Array } {
  const length = Math.min(xs.length, ys.length);
  const vertices = new Float32Array(length * 4);
  const indices = new Uint32Array(length);
  const runs: LineRun[] = [];
  let origin: [number, number] = [0, 0];
  const extent: [number, number] = [0, 0];
  let count = 0;
  let first = 0;
  const finishRun = () => {
    if (count > first) runs.push({ first, count: count - first });
    first = count;
  };
  for (let index = 0; index < length; index++) {
    const x = xs[index];
    const y = ys[index];
    if (!Number.isFinite(x) || y == null || !Number.isFinite(y)) {
      if (!spanGaps || Number.isNaN(y)) finishRun();
      continue;
    }
    if (!count) origin = [x, y];
    const dx = x - origin[0];
    const dy = y - origin[1];
    extent[0] = Math.max(extent[0], Math.abs(dx));
    extent[1] = Math.max(extent[1], Math.abs(dy));
    const xh = Math.fround(dx);
    const yh = Math.fround(dy);
    if (!Number.isFinite(xh) || !Number.isFinite(yh)) throw new Error('Coordinate range exceeds WebGL precision.');
    const offset = count * 4;
    vertices[offset] = xh;
    vertices[offset + 1] = dx - xh;
    vertices[offset + 2] = yh;
    vertices[offset + 3] = dy - yh;
    indices[count++] = index;
  }
  finishRun();
  return { origin, extent, count, indices: count === length ? null : indices.subarray(0, count), runs, vertices: vertices.subarray(0, count * 4) };
}

/** Return segment ranges, retaining neighbours on both sides of a time viewport. */
export function visibleLineRuns(line: LineGeometry, xs: number[], min: number, max: number, ordered: boolean): LineRun[] {
  let first = 0;
  let last = line.count - 1;
  if (ordered && line.count) {
    const xAt = (index: number) => xs[line.indices?.[index] ?? index];
    if (xAt(last) < min || xAt(0) > max) return [];
    const bound = (value: number, upper: boolean) => {
      let low = 0;
      let high = line.count;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (xAt(mid) < value || (upper && xAt(mid) === value)) low = mid + 1;
        else high = mid;
      }
      return low;
    };
    first = Math.max(0, bound(min, false) - 1);
    last = Math.min(last, bound(max, true));
  }
  return line.runs.flatMap(run => {
    const start = Math.max(first, run.first);
    const end = Math.min(last, run.first + run.count - 1);
    return end > start ? [{ first: start, count: end - start }] : [];
  });
}
