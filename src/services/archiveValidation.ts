/** Small, typed readers for the persisted UGS boundary. Errors include the field path. */
export type Reader<T> = (value: unknown, path: string) => T;

function invalid(path: string, expected: string): never {
  throw new Error(`Invalid archive ${path}: expected ${expected}`);
}

export const text: Reader<string> = (value, path) => typeof value === 'string' ? value : invalid(path, 'a string');
export const boolean: Reader<boolean> = (value, path) => typeof value === 'boolean' ? value : invalid(path, 'a boolean');
export const number: Reader<number> = (value, path) => typeof value === 'number' && Number.isFinite(value) ? value : invalid(path, 'a finite number');
export const count: Reader<number> = (value, path) => {
  const result = number(value, path);
  return Number.isSafeInteger(result) && result >= 0 ? result : invalid(path, 'a nonnegative integer');
};
export function between(min: number, max: number): Reader<number> {
  return (value, path) => {
    const result = number(value, path);
    return result >= min && result <= max ? result : invalid(path, `a number in [${min}, ${max}]`);
  };
}
export function oneOf<const T extends string | number>(...values: T[]): Reader<T> {
  return (value, path) => values.find(candidate => candidate === value) ?? invalid(path, values.join(' | '));
}
export function optional<T>(read: Reader<T>): Reader<T | undefined> {
  return (value, path) => value == null ? undefined : read(value, path);
}
export function fallback<T>(read: Reader<T>, initial: () => NoInfer<T>): Reader<T> {
  return (value, path) => value == null ? initial() : read(value, path);
}
export function nullable<T>(read: Reader<T>): Reader<T | null> {
  return (value, path) => value == null ? null : read(value, path);
}
export function array<T>(read: Reader<T>): Reader<T[]> {
  return (value, path) => Array.isArray(value)
    ? value.map((entry, index) => read(entry, `${path}[${index}]`)) : invalid(path, 'an array');
}
export function record<T>(read: Reader<T>): Reader<Record<string, T>> {
  return (value, path) => Object.fromEntries(Object.entries(asObject(value, path))
    .map(([key, entry]) => [key, read(entry, `${path}.${key}`)]));
}
export function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'an object');
  return value as Record<string, unknown>;
}
export function object<S extends Record<string, Reader<unknown>>>(shape: S): Reader<{ [K in keyof S]: ReturnType<S[K]> }> {
  return (value, path) => {
    const source = asObject(value, path);
    const entries = Object.entries(shape).map(([key, read]) => [key, read(source[key], path ? `${path}.${key}` : key)]);
    // Every returned property has been read with its matching reader above.
    return Object.fromEntries(entries) as { [K in keyof S]: ReturnType<S[K]> };
  };
}
export function tagged<K extends string, T>(key: K, variants: Record<string, Reader<T>>): Reader<T> {
  return (value, path) => {
    const source = asObject(value, path);
    const tag = text(source[key], `${path}.${key}`);
    const read = Object.hasOwn(variants, tag) ? variants[tag] : undefined;
    return read ? read(value, path) : invalid(`${path}.${key}`, Object.keys(variants).join(' | '));
  };
}
