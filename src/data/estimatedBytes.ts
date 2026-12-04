const estimates = new WeakMap<object, number>();

/** Conservative retained-data estimate, not a browser/process RSS measurement. */
export function estimatedBytes(value: unknown): number {
  if (typeof value === 'string') return 24 + value.length * 2;
  if (value === null || value === undefined) return 8;
  if (typeof value !== 'object') return 8;
  const known = estimates.get(value);
  if (known !== undefined) return known;
  const bytes = Array.isArray(value)
    ? 32 + value.reduce((sum, item) => sum + 8 + estimatedBytes(item), 0)
    : 64 + Object.entries(value).reduce((sum, [key, item]) => sum + 16 + key.length * 2 + estimatedBytes(item), 0);
  estimates.set(value, bytes);
  return bytes;
}
