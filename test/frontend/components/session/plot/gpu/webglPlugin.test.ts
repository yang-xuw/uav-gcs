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
  mocks.renderer.upload.mockImplementation((xs, ys, spanGaps, _previous, order) => ({ ...packLine(xs, ys, spanGaps, order), buffer: {}, capacity: 64 }));
  mocks.acquire.mockImplementation((notify: () => void) => {
    mocks.unavailable = notify;
    return { renderer: mocks.renderer, release: mocks.release };
  });
});

function fixture(orderedX = true) {
  const nativePath = vi.fn(() => null);
  const plot = { series: [{}, { show: true, spanGaps: true, paths: nativePath, stroke: '#22d3ee', width: 1.6 }],
    data: [null, [[0, 1, 2, 3], [2, 4, 1, 5]]],
    scales: { x: { min: 0, max: 3 }, y: { min: 0, max: 6 } },
    bbox: { left: 50, top: 10, width: 400, height: 200 },
    ctx: { canvas: { width: 500 } }, width: 500, redraw: vi.fn(),
  } as unknown as uPlot;
  const plugin = webglPlugin(orderedX);
  const hooks = plugin.hooks as uPlot.Hooks.Defs;
  hooks.init!(plot, {} as uPlot.Options, plot.data);
  return { plot, hooks, nativePath };
}

it('uploads the points of each view and reuses them for Y-only changes and hidden series', () => {
  const { plot, hooks, nativePath } = fixture();
  const [xs, ys] = plot.data[1] as unknown as number[][];
  hooks.draw!(plot);
  plot.series[1].paths!(plot, 1, 0, 3);
  expect(nativePath).not.toHaveBeenCalled();
  expect(mocks.renderer.upload).toHaveBeenLastCalledWith(xs, ys, true, undefined, [0, 1, 2, 3]);
  const first = mocks.renderer.upload.mock.results[0].value;
  plot.scales.y = { min: -1, max: 7 };
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledOnce();
  expect(mocks.renderer.draw).toHaveBeenLastCalledWith(first, { min: 0, max: 3 }, { min: -1, max: 7 }, '#22d3ee', 1.6, 1);
  // Zooming packs the visible window and its neighbours into the same buffer.
  plot.scales.x = { min: 1.2, max: 1.8 };
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenLastCalledWith(xs, ys, true, first, [1, 2]);
  expect(mocks.renderer.draw.mock.lastCall?.[0].runs).toEqual([{ first: 0, count: 1 }]);
  plot.bbox.width = 800;
  hooks.draw!(plot);
  expect(mocks.renderer.begin).toHaveBeenLastCalledWith(800, 200);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(3);
  plot.series[1].show = false;
  const draws = mocks.renderer.draw.mock.calls.length;
  hooks.draw!(plot);
  expect(mocks.renderer.draw).toHaveBeenCalledTimes(draws);
  plot.series[1].show = true;
  plot.data[1] = [[0, 1, 2, 3, 4], [2, 4, 1, 5, 3]] as unknown as number[];
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(4);
  hooks.destroy!(plot);
  expect(mocks.renderer.deleteLine).toHaveBeenCalledOnce();
  expect(mocks.release).toHaveBeenCalledOnce();
});

it('bounds a dense ordered view by the chart width and repacks custom X for each view', () => {
  const dense = fixture();
  const xs = Array.from({ length: 200_000 }, (_, index) => index / 1000);
  const ys = xs.map(x => Math.sin(x * 37) + (x === 123 ? 9 : 0));
  dense.plot.data[1] = [xs, ys] as unknown as number[];
  dense.plot.scales.x = { min: 0, max: 200 };
  dense.hooks.draw!(dense.plot);
  const order = mocks.renderer.upload.mock.lastCall?.[4] as number[];
  expect(order.length).toBeLessThanOrEqual(4 * 400 + 2);
  expect(order).toContain(123_000);
  dense.hooks.destroy!(dense.plot);

  // A sparse custom-X series packs every sample once, for every view.
  mocks.renderer.upload.mockClear();
  const unordered = fixture(false);
  unordered.hooks.draw!(unordered.plot);
  unordered.plot.scales.y = { min: 1, max: 4 };
  unordered.plot.scales.x = { min: 1, max: 2 };
  unordered.hooks.draw!(unordered.plot);
  expect(mocks.renderer.upload).toHaveBeenCalledOnce();
  expect(mocks.renderer.upload.mock.lastCall?.[4]).toBeUndefined();

  // A dense path selects points for both axes, so a Y-only change packs again.
  const path = Array.from({ length: 50_000 }, (_, index) => index / 50_000);
  unordered.plot.data[1] = [path.map(t => Math.cos(t * 9)), path.map(t => Math.sin(t * 7))] as unknown as number[];
  unordered.plot.scales.x = { min: -1, max: 1 };
  unordered.plot.scales.y = { min: -1, max: 1 };
  unordered.hooks.draw!(unordered.plot);
  const selected = mocks.renderer.upload.mock.lastCall?.[4] as number[];
  expect(selected.length).toBeLessThan(5000);
  unordered.plot.scales.y = { min: -0.5, max: 1 };
  unordered.hooks.draw!(unordered.plot);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(3);
  unordered.hooks.destroy!(unordered.plot);
});

it('keeps every packed sample of a custom-X series across views that select fewer points', () => {
  const { plot, hooks } = fixture(false);
  // Independent consecutive samples: inside the view nearly every segment is drawn.
  let seed = 7;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const cloud = () => [Array.from({ length: 200_000 }, random), Array.from({ length: 200_000 }, random)];
  plot.data[1] = cloud() as unknown as number[];
  const full = () => { plot.scales.x = { min: 0, max: 1 }; plot.scales.y = { min: 0, max: 1 }; };
  const away = () => { plot.scales.x = { min: 5, max: 6 }; };
  const uploads = () => mocks.renderer.upload.mock.calls.map(call => call[4] ? 'selected' : 'all');
  const drawn = () => mocks.renderer.draw.mock.lastCall?.[0];

  full();
  hooks.draw!(plot);
  const all = drawn();
  away();
  hooks.draw!(plot);
  const selected = drawn();
  expect(uploads()).toEqual(['all', 'selected']);
  expect(selected.runs.at(-1).first + selected.runs.at(-1).count).toBeLessThan(10);
  // Back to a view drawing every sample: the packed samples are reused, the selection freed.
  full();
  plot.scales.y = { min: -0.1, max: 1 };
  hooks.draw!(plot);
  expect(uploads()).toEqual(['all', 'selected']);
  expect(drawn()).toBe(all);
  expect(mocks.renderer.deleteLine).toHaveBeenCalledExactlyOnceWith(selected);

  // New samples are packed again only once a view draws all of them.
  plot.data[1] = cloud() as unknown as number[];
  away();
  hooks.draw!(plot);
  expect(uploads()).toEqual(['all', 'selected', 'selected']);
  expect(mocks.renderer.deleteLine).toHaveBeenLastCalledWith(all);
  full();
  hooks.draw!(plot);
  expect(uploads()).toEqual(['all', 'selected', 'selected', 'all']);
  mocks.renderer.deleteLine.mockClear();
  hooks.destroy!(plot);
  expect(mocks.renderer.deleteLine).toHaveBeenCalledExactlyOnceWith(drawn());
});

it('uploads only an added series and frees removed series immediately', () => {
  const { plot, hooks } = fixture();
  hooks.draw!(plot);
  const [xs, ys] = plot.data[1] as unknown as number[][];
  expect(mocks.renderer.upload).toHaveBeenCalledWith(xs, ys, true, undefined, [0, 1, 2, 3]);
  plot.series.push({ show: true, paths: vi.fn(() => null), stroke: '#34d399' });
  (plot.data as unknown as number[][][]).push([[0.5, 1.5], [1, 2]]);
  hooks.addSeries!(plot, 2);
  hooks.draw!(plot);
  expect(mocks.renderer.upload).toHaveBeenCalledTimes(2);
  expect(mocks.renderer.upload).toHaveBeenLastCalledWith([0.5, 1.5], [1, 2], false, undefined, [0, 1]);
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
