export interface SeriesStatistics {
  count: number; missing: number; min: number | null; max: number | null;
  mean: number | null; stdDev: number | null; rms: number | null; delta: number | null;
}

/** Sample-weighted statistics over [start, end], excluding missing/non-finite values. */
export function calculateStatistics(numbers: Float64Array, start: number, end: number): SeriesStatistics {
  let count = 0, missing = 0, min = Infinity, max = -Infinity, mean = 0, m2 = 0;
  let scale = 0, scaledSquares = 0, first = 0, last = 0;
  for (let index = 0; index < numbers.length; index += 2) {
    const time = numbers[index], value = numbers[index + 1];
    if (time < start || time > end) continue;
    if (!Number.isFinite(value)) { missing++; continue; }
    if (!count) first = value;
    last = value; count++;
    min = Math.min(min, value); max = Math.max(max, value);
    const delta = value - mean;
    mean += delta / count; m2 += delta * (value - mean);
    const magnitude = Math.abs(value);
    if (magnitude > scale) { scaledSquares = scaledSquares * (scale / magnitude) ** 2 + 1; scale = magnitude; }
    else if (scale) scaledSquares += (magnitude / scale) ** 2;
  }
  return { count, missing, min: count ? min : null, max: count ? max : null, mean: count ? mean : null,
    stdDev: count ? Math.sqrt(Math.max(0, m2 / count)) : null,
    rms: count ? scale * Math.sqrt(scaledSquares / count) : null, delta: count ? last - first : null };
}
