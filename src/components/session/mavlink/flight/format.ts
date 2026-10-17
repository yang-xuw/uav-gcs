const GPS_FIXES = [
  ['NO_GPS', 'No GPS'], ['NO_FIX', 'No fix'], ['2D_FIX', '2D fix'],
  ['3D_FIX', '3D fix'], ['DGPS', 'DGPS'], ['RTK_FLOAT', 'RTK float'],
  ['RTK_FIXED', 'RTK fixed'], ['STATIC', 'Static'], ['PPP', 'PPP'],
] as const;

export function gpsFixType(value: string | number | boolean | null): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  if (typeof value !== 'string') return null;
  const index = GPS_FIXES.findIndex(([name]) => value === `GPS_FIX_TYPE_${name}`);
  return index < 0 ? null : index;
}

export function gpsFixLabel(fix: number | null): string {
  return fix === null ? '—' : GPS_FIXES[fix]?.[1] ?? `Fix ${fix}`;
}

export function normalizeHeading(value: number): number {
  return ((value % 360) + 360) % 360;
}

export function headingLabel(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—';
  const hundredths = Math.round(normalizeHeading(value) * 100) % 36_000;
  return `${(hundredths / 100).toFixed(2).padStart(6, '0')}°`;
}
