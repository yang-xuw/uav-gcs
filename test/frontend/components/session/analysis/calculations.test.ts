import { describe, expect, it } from 'vitest';
import { compileExpression } from '@src/components/session/analysis/expression';
import { DerivedEngine } from '@src/components/session/analysis/derivedEngine';
import { calculateStatistics } from '@src/components/session/analysis/statistics';
import { PlotSeriesCache } from '@src/components/session/plot/data';
import { packLine } from '@src/components/session/plot/gpu/lineGeometry';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import type { DerivedChannel } from '@src/models/plot';

const definition: DerivedChannel = { id: 'error', name: 'Error', unit: 'm', expression: 'A-B', interpolation: 'linear',
  inputs: [{ alias: 'A', channelKey: 'a' }, { alias: 'B', channelKey: 'b' }] };
const pairs = (...values: number[]) => new Float64Array(values);

describe('calculated channels', () => {
  it('evaluates arithmetic precedence, scientific notation, vector norms and radians', () => {
    expect(compileExpression('sqrt(A*A+B*B) + 1e-3', ['A', 'B'])([3, 4])).toBeCloseTo(5.001);
    expect(compileExpression('-A^2 + 2^3^2', ['A'])([3])).toBe(503);
    expect(compileExpression('sin(pi/2) * max(A, B, 2)', ['A', 'B'])([1, 3])).toBe(3);
  });
  it.each(['A.constructor', 'globalThis', 'A; alert(1)', 'sqrt(A, B)', 'C+A', 'A+', '1e999', 'min()', 'A[0]'])('rejects invalid formula %s', formula => {
    expect(() => compileExpression(formula, ['A', 'B'])).toThrow();
  });
  it('aligns different sample rates on the first input and repairs the tail when delayed neighbours arrive', () => {
    const engine = new DerivedEngine();
    const first = engine.run([definition], [
      { key: 'a', start: 0, numbers: pairs(0, 10, 50, 12, 100, 14, 150, 16) },
      { key: 'b', start: 0, numbers: pairs(0, 1, 100, 3) },
    ])[0];
    expect([...first.numbers]).toEqual([0, 9, 50, 10, 100, 11, 150, NaN]);
    const next = engine.run([definition], [{ key: 'b', start: 2, numbers: pairs(200, 5) }])[0];
    expect(next.start).toBe(2);
    expect([...next.numbers]).toEqual([100, 11, 150, 12]);
    expect(engine.run([definition], [])).toEqual([]);
  });
  it('preserves duplicate timestamps, fractional milliseconds and invalid-result gaps', () => {
    const engine = new DerivedEngine();
    const result = engine.run([{ ...definition, expression: 'A/B' }], [
      { key: 'a', start: 0, numbers: pairs(100.001, 10, 100.001, 20, 101.002, 30) },
      { key: 'b', start: 0, numbers: pairs(100.001, 2, 100.001, 4, 101.002, 0) },
    ])[0];
    expect([...result.numbers]).toEqual([100.001, 5, 100.001, 5, 101.002, NaN]);
  });
  it('leaves long gaps empty and supports bounded previous-sample alignment', () => {
    const patches = [
      { key: 'a', start: 0, numbers: pairs(50, 10, 150, 20, 2000, 30, 4000, 40) },
      { key: 'b', start: 0, numbers: pairs(0, 1, 100, 2, 200, 3, 3000, 4) },
    ];
    expect([...new DerivedEngine().run([definition], patches)[0].numbers]).toEqual([50, 8.5, 150, 17.5, 2000, NaN, 4000, NaN]);
    expect([...new DerivedEngine().run([{ ...definition, interpolation: 'previous' }], patches)[0].numbers]).toEqual([50, 9, 150, 18, 2000, NaN, 4000, NaN]);
  });
  it('recomputes on source replacement and expression edits, and removes stale results for missing inputs', () => {
    const engine = new DerivedEngine();
    const patches = [{ key: 'a', start: 0, numbers: pairs(0, 3, 100, 5) }, { key: 'b', start: 0, numbers: pairs(0, 1, 100, 2) }];
    engine.run([definition], patches);
    expect([...engine.run([{ ...definition, expression: 'A+B' }], [])[0].numbers]).toEqual([0, 4, 100, 7]);
    expect([...engine.run([definition], [{ key: 'a', start: 0, numbers: pairs(0, 10) }])[0].numbers]).toEqual([0, 9]);
    expect(engine.run([definition], [{ key: 'b', start: 0, numbers: pairs() }])[0]).toMatchObject({ start: 0, error: expect.stringContaining('no samples') });
  });
  it('keeps actual gaps through plot data and GPU packing, unaffected by other channels', () => {
    const derived = ChannelSampleBuffer.empty.appendNumeric({ sessionId: 's', channelKey: '$derived/e' }, pairs(0, 1, 100, 2, 200, NaN, 300, 3, 400, 4));
    const other = ChannelSampleBuffer.empty.appendNumeric({ sessionId: 's', channelKey: 'other' }, pairs(50, 0, 150, 0, 250, 0));
    const data = new PlotSeriesCache().build({ derived, other }, ['derived', 'other'], '', 0, 'source-relative')!;
    const [xs, ys] = data[1] as unknown as number[][];
    expect(ys).toEqual([1, 2, NaN, 3, 4]);
    expect(packLine(xs, ys, true).runs).toEqual([{ first: 0, count: 1 }, { first: 2, count: 1 }]);
  });
});

describe('interval statistics', () => {
  it('uses inclusive source bounds and population statistics, excluding invalid values', () => {
    const result = calculateStatistics(pairs(0, 999, 100.001, 1, 100.002, 2, 100.003, NaN, 100.004, 3, 200, -999), 100.001, 100.004);
    expect(result).toMatchObject({ count: 3, missing: 1, min: 1, max: 3, mean: 2, delta: 2 });
    expect(result.stdDev).toBeCloseTo(Math.sqrt(2 / 3));
    expect(result.rms).toBeCloseTo(Math.sqrt(14 / 3));
  });
  it('handles empty, constant and single-point intervals without fabricated zeros', () => {
    expect(calculateStatistics(pairs(0, NaN), 1, 2)).toMatchObject({ count: 0, min: null, mean: null, rms: null });
    expect(calculateStatistics(pairs(0, -5), 0, 0)).toMatchObject({ count: 1, mean: -5, stdDev: 0, rms: 5, delta: 0 });
  });
});
