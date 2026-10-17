import { timePath } from '@src/components/session/plot/timePath';
import type uPlot from 'uplot';
import { expect, it, vi } from 'vitest';

const { linear } = vi.hoisted(() => ({ linear: vi.fn(() => null) }));
vi.mock('uplot', () => ({ default: { paths: { linear: () => linear } } }));

it('clips a cached time series to the viewport with neighbours and duplicate boundary times', () => {
  const plot = { data: [null, [[0, 1, 1, 2, 3, 4], [0, 7, 9, -5, 3, 4]]], scales: { x: { min: 1, max: 2 } } } as unknown as uPlot;
  timePath(plot, 1, 0, 5);
  expect(linear).toHaveBeenLastCalledWith(plot, 1, 0, 4);
  plot.scales.x = { min: 2.1, max: 2.9 };
  timePath(plot, 1, 0, 5);
  expect(linear).toHaveBeenLastCalledWith(plot, 1, 3, 4);
  plot.scales.x = { min: 5, max: 6 };
  expect(timePath(plot, 1, 0, 5)).toBeNull();
  expect(linear).toHaveBeenCalledTimes(2);
});
