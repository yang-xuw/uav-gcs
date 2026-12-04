import { axisTickDecimals, formatAxisTick } from '@src/components/session/plot/format';
import { describe, expect, it } from 'vitest';

describe('axis tick formatting', () => {
  it('uses the fewest decimals that keep ticks distinct', () => {
    expect(axisTickDecimals(5)).toBe(0);
    expect(axisTickDecimals(20)).toBe(0);
    expect(axisTickDecimals(0.5)).toBe(1);
    expect(axisTickDecimals(0.1)).toBe(1);
    expect(axisTickDecimals(0.25)).toBe(2);
    expect(axisTickDecimals(0.002)).toBe(3);
  });

  it('drops trailing zeros the tick spacing does not need', () => {
    expect(formatAxisTick(15740, 20, 3)).toBe('15740');
    expect(formatAxisTick(-5, 1, 3, 's')).toBe('-5s');
    expect(formatAxisTick(0.2, 0.1, 3)).toBe('0.2');
    expect(formatAxisTick(-0.0000001, 0.1, 3)).toBe('0.0');
  });

  it('keeps the Decimals setting as an upper bound', () => {
    expect(formatAxisTick(0.25, 0.25, 1)).toBe('0.3');
    expect(formatAxisTick(1.234, undefined, 2)).toBe('1.23');
  });

  it('falls back to integers for invalid increments', () => {
    expect(axisTickDecimals(0)).toBe(0);
    expect(axisTickDecimals(Number.NaN)).toBe(0);
  });
});
