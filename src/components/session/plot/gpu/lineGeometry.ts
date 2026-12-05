/** `count` segments, from packed point `first` to point `first + count`. */
export interface LineRun { first: number; count: number; }

export interface LineGeometry {
  origin: [number, number];
  extent: [number, number];
  runs: LineRun[];
}

/** Split a relative coordinate before uploading it; raw samples stay Float64. */
export function splitCoordinate(value: number): [number, number] {
  const high = Math.fround(value);
  if (!Number.isFinite(high)) throw new Error('Coordinate range exceeds WebGL precision.');
  return [high, Math.fround(value - high)];
}

/**
 * Pack points relative to the first one as high/low Float32 pairs. `order` lists the
 * source indices to draw (see lineDetail); without it every point is packed. NaN always
 * breaks a line, other undrawable values only when gaps are not spanned.
 */
export function packLine(
  xs: readonly number[],
  ys: readonly (number | null)[],
  spanGaps: boolean,
  order?: readonly number[],
): LineGeometry & { vertices: Float32Array } {
  const length = order ? order.length : Math.min(xs.length, ys.length);
  const vertices = new Float32Array(length * 4);
  const runs: LineRun[] = [];
  let origin: [number, number] = [0, 0];
  const extent: [number, number] = [0, 0];
  let count = 0;
  let first = 0;
  const finishRun = () => {
    if (count - first > 1) runs.push({ first, count: count - first - 1 });
    first = count;
  };
  for (let position = 0; position < length; position++) {
    const index = order ? order[position] : position;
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
    count++;
  }
  finishRun();
  return { origin, extent, runs, vertices: vertices.subarray(0, count * 4) };
}
