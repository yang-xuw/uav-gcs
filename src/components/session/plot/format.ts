import type uPlot from 'uplot';
import type { PlotFieldOption } from '../../../models/plot';
import { DEFAULT_DECIMAL_PLACES, MAX_DECIMAL_PLACES } from './constants';
import { getSeriesArrays } from './data';
import type { TooltipWidths } from './types';
import { clamp } from './view';

export function normalizeDecimalPlaces(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_DECIMAL_PLACES;
  return clamp(Math.trunc(value ?? DEFAULT_DECIMAL_PLACES), 0, MAX_DECIMAL_PLACES);
}

export function toPlainDecimal(value: number): string {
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

export function formatFixedNumber(value: number, decimalPlaces: number): string {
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

export function formatAxisTick(value: number, decimalPlaces: number, suffix = '') {
  return `${formatFixedNumber(value, decimalPlaces)}${suffix}`;
}

export function fmtNumber(value: number | null, decimalPlaces: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return formatFixedNumber(value, decimalPlaces);
}

export function reservedNumberWidth(value: number, decimalPlaces: number): number {
  return 1 + formatFixedNumber(Math.abs(value), decimalPlaces).length;
}

export function computeTooltipWidths(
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
