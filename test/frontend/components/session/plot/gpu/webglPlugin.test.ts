import { packLine } from '@src/components/session/plot/gpu/lineGeometry';
import { webglPlugin } from '@src/components/session/plot/gpu/webglPlugin';
import type uPlot from 'uplot';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(), unavailable: undefined as (() => void) | undefined,
  renderer: { upload: vi.fn(), begin: vi.fn(), draw: vi.fn(), composite: vi.fn(), deleteLine: vi.fn() } }));
vi.mock('@src/components/session/plot/gpu/WebglLineRenderer', () => ({ acquireWebglRenderer: mocks.acquire }));

beforeEach(() => {
  Object.values(mocks.renderer).forEach(mock => mock.mockReset());
  mocks.acquire.mockReset();
  mocks.release.mockReset();
  mocks.renderer.upload.mockImplementation((xs, ys, spanGaps) => ({ ...packLine(xs, ys, spanGaps), buffer: {}, capacity: 64 }));
  mocks.acquire.mockImplementation((notify: () => void) => {
    mocks.unavailable = notify;
    return { renderer: mocks.renderer, release: mocks.release };
  });
});

function fixture() {
  const nativePath = vi.fn(() => null);
  const plot = { series: [{}, { show: true, spanGaps: true, paths: nativePath, stroke: '#22d3ee', width: 1.6 }],
    data: [null, [[0, 1, 2, 3], [2, 4, 1, 5]]],
    scales: { x: { min: 0, max: 3 }, y: { min: 0, max: 6 } },
    bbox: { left: 50, top: 10, width: 400, height: 200 },
    ctx: { canvas: { width: 500 } }, width: 500, redraw: vi.fn(),
  } as unknown as uPlot;
  const plugin = webglPlugin(true);
  const hooks = plugin.hooks as uPlot.Hooks.Defs;
  hooks.init!(plot, {} as uPlot.Options, plot.data);
  return { plot, hooks, nativePath };
}

it('reuses GPU buffers through zoom, pan, visibility and resize; new samples upload once', () => {
  const { plot, hooks, nativePath } = fixture();
  hooks.draw!(plot);
  plot.series[1].paths!(plot, 1, 0, 3);
  expect(nativePath).not.toHaveBeenCalled();
  plot.scales.x = { min: 1.2, max: 1.8 };
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledOnce();
  expect(mocks.renderer.draw.mock.lastCall?.[1]).toEqual([{ first: 1, count: 1 }]);
  plot.bbox.width = 800;
  hooks.draw!(plot);
  expect(mocks.renderer.begin).toHaveBeenLastCalledWith(800, 200);
  plot.series[1].show = false;
  const draws = mocks.renderer.draw.mock.calls.length;
  hooks.draw!(plot);
  expect(mocks.renderer.draw).toHaveBeenCalledTimes(draws);
  plot.series[1].show = true;
  plot.data[1] = [[0, 1, 2, 3, 4], [2, 4, 1, 5, 3]] as unknown as number[];
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(2);
  hooks.destroy!(plot);
  expect(mocks.renderer.deleteLine).toHaveBeenCalledOnce();
  expect(mocks.release).toHaveBeenCalledOnce();
});

it('uploads only an added series and frees removed series immediately', () => {
  const { plot, hooks } = fixture();
  hooks.draw!(plot);
  const [xs, ys] = plot.data[1] as unknown as number[][];
  expect(mocks.renderer.upload).toHaveBeenCalledWith(xs, ys, true, undefined);
  plot.series.push({ show: true, paths: vi.fn(() => null), stroke: '#34d399' });
  (plot.data as unknown as number[][][]).push([[0.5, 1.5], [1, 2]]);
  hooks.addSeries!(plot, 2);
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(2);
  expect(mocks.renderer.upload).toHaveBeenLastCalledWith([0.5, 1.5], [1, 2], false, undefined);
  plot.series.splice(1, 1);
  plot.data.splice(1, 1);
  hooks.delSeries!(plot, 1);
  expect(mocks.renderer.deleteLine).toHaveBeenCalledOnce();
  hooks.destroy!(plot);
});

it('restores Canvas drawing after context loss without discarding samples or axes', async () => {
  const { plot, hooks, nativePath } = fixture();
  hooks.draw!(plot);
  const data = plot.data;
  mocks.unavailable!();
  await Promise.resolve();
  expect(plot.redraw).toHaveBeenCalledWith(true, false);
  plot.series[1].paths!(plot, 1, 0, 3);
  expect(nativePath).toHaveBeenCalledOnce();
  expect(plot.data).toBe(data);
  expect(plot.scales.x).toEqual({ min: 0, max: 3 });
  expect(mocks.release).toHaveBeenCalledOnce();
  hooks.destroy!(plot);
  expect(mocks.release).toHaveBeenCalledOnce();
});

it('keeps native paths when unavailable and cancels a fallback redraw after destruction', async () => {
  mocks.acquire.mockReturnValueOnce(null);
  const native = fixture();
  native.hooks.draw!(native.plot);
  expect(native.plot.series[1].paths).toBe(native.nativePath);
  expect(mocks.renderer.begin).not.toHaveBeenCalled();
  native.hooks.destroy!(native.plot);
  const failing = fixture();
  mocks.renderer.begin.mockImplementationOnce(() => { throw new Error('allocation failed'); });
  failing.hooks.draw!(failing.plot);
  failing.hooks.destroy!(failing.plot);
  await Promise.resolve();
  expect(failing.plot.redraw).not.toHaveBeenCalled();
  expect(mocks.release).toHaveBeenCalledOnce();
});
