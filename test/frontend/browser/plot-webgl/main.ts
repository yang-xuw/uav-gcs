import 'uplot/dist/uPlot.min.css';
import uPlot from 'uplot';
import { webglPlugin } from '../../../../src/components/session/plot/gpu/webglPlugin';
import { xyPathBuilder } from '../../../../src/components/session/plot/theme';

interface Fixture {
  title: string;
  xs: number[];
  ys: (number | null)[];
  x: { min: number; max: number };
  y: { min: number; max: number };
  ordered: boolean;
  spanGaps: boolean;
}

const epoch = 1_760_000_000;
const fixtures: Fixture[] = [
  { title: 'Microseconds after a long timeline / large Y offset',
    xs: [epoch, epoch + 600, epoch + 600.0002, epoch + 600.0005, epoch + 600.0008, epoch + 600.001],
    ys: [1e12, 1e12 + 0.002, 1e12 + 0.008, 1e12 + 0.003, 1e12 + 0.009, 1e12 + 0.005],
    x: { min: epoch + 600, max: epoch + 600.001 }, y: { min: 1e12, max: 1e12 + 0.01 }, ordered: true, spanGaps: true },
  { title: 'Gaps and duplicate timestamps', xs: [0, 1, 1, 2, 3, 4, 5, 6, 7], ys: [1, 3, 6, 3, null, 6, 3, 5, 2],
    x: { min: 0, max: 7 }, y: { min: 0, max: 8 }, ordered: true, spanGaps: false },
  { title: 'Unordered XY loop', xs: [2, 5, 7, 4, 2, 6], ys: [1, 3, 6, 7, 1, 4],
    x: { min: 0, max: 8 }, y: { min: 0, max: 8 }, ordered: false, spanGaps: true },
];

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
let plots: uPlot[] = [];
let running = false;

/** Dense noise with isolated spikes and a NaN gap: far more samples than pixel columns. */
function denseFixture(): Fixture {
  const xs = Array.from({ length: 300_000 }, (_, index) => epoch + index * 0.0025);
  const ys: (number | null)[] = xs.map((_, index) => Math.sin(index / 9000) + ((index * 7919) % 1000) / 2500);
  ys[123_456] = 3;
  ys[234_567] = -3;
  for (let index = 150_000; index < 152_000; index++) ys[index] = NaN;
  return { title: 'Dense samples: column extremes against every segment', xs, ys,
    x: { min: epoch + 50, max: epoch + 700 }, y: { min: -3.5, max: 3.5 }, ordered: true, spanGaps: true };
}

/** A wandering path with pixel-scale noise, a NaN gap and excursions beyond the view (custom X). */
function denseXyFixture(): Fixture {
  const count = 300_000;
  const xs = Array.from({ length: count }, (_, index) => Math.cos(index / 7000) * (1 + index / count) + ((index * 7919) % 1000) / 200_000);
  const ys: (number | null)[] = xs.map((_, index) => Math.sin(index / 4100) + ((index * 104_729) % 1000) / 200_000);
  for (let index = 200_000; index < 200_500; index++) ys[index] = NaN;
  return { title: 'Dense custom X: block bounds against every segment', xs, ys,
    x: { min: -1.3, max: 1.6 }, y: { min: -1.1, max: 1.1 }, ordered: false, spanGaps: true };
}

/** Two overlapping clouds of independent consecutive samples: most pixels are covered fully, many times over. */
function layeredClouds(gpu: boolean, host: HTMLElement, alpha = 1): uPlot {
  let seed = 11;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const cloud = (offset: number) => [Array.from({ length: 60_000 }, () => offset + random()), Array.from({ length: 60_000 }, random)];
  const series = (stroke: string): uPlot.Series => ({ stroke, alpha, width: 1.6, points: { show: false }, spanGaps: true, paths: everySegmentPath,
    facets: [{ scale: 'x', auto: false, sorted: 0 }, { scale: 'y', auto: false, sorted: 0 }] });
  const chart = new uPlot({ mode: 2, width: 500, height: 220, legend: { show: false }, cursor: { show: false },
    plugins: gpu ? [webglPlugin(false)] : [],
    scales: { x: { time: false, auto: false, range: [-0.1, 1.6] }, y: { auto: false, range: [-0.1, 1.1] } },
    axes: [{ show: false }, { show: false }],
    series: [{}, series('#34d399'), series('#38bdf8')],
  }, [null, cloud(0), cloud(0.5)] as unknown as uPlot.AlignedData, host);
  plots.push(chart);
  return chart;
}

/** Of the pixels both charts cover fully, the share whose colour is nearest the same curve colour. */
function colourAgreement(first: uPlot, second: uPlot, colours: [number, number, number][]): number {
  const width = first.ctx.canvas.width;
  const height = first.ctx.canvas.height;
  const a = first.ctx.getImageData(0, 0, width, height).data;
  const b = second.ctx.getImageData(0, 0, width, height).data;
  const nearest = (data: Uint8ClampedArray, offset: number) => colours.reduce((best, colour, index) => {
    const distance = Math.hypot(data[offset] - colour[0], data[offset + 1] - colour[1], data[offset + 2] - colour[2]);
    return distance < best.distance ? { index, distance } : best;
  }, { index: -1, distance: Infinity }).index;
  let total = 0;
  let matched = 0;
  for (let offset = 0; offset < a.length; offset += 4) {
    if (a[offset + 3] < 250 || b[offset + 3] < 250) continue;
    total++;
    if (nearest(a, offset) === nearest(b, offset)) matched++;
  }
  return total ? matched / total : 0;
}

/**
 * Largest premultiplied channel difference between two charts, separately for pixels
 * covered fully in both and for the rest. Rounding while blending many fragments shifts
 * the colour of fully covered pixels by a few levels; partly covered pixels must not change.
 * Canvas pixels are read unpremultiplied, which magnifies one stored level by 255/alpha.
 */
function channelDifference(first: uPlot, second: uPlot): { opaque: number; partial: number } {
  const width = first.ctx.canvas.width;
  const height = first.ctx.canvas.height;
  const a = first.ctx.getImageData(0, 0, width, height).data;
  const b = second.ctx.getImageData(0, 0, width, height).data;
  const result = { opaque: 0, partial: 0 };
  for (let offset = 0; offset < a.length; offset += 4) {
    let difference = Math.abs(a[offset + 3] - b[offset + 3]);
    for (let channel = 0; channel < 3; channel++) {
      const stored = (data: Uint8ClampedArray) => data[offset + channel] * data[offset + 3] / 255;
      difference = Math.max(difference, Math.round(Math.abs(stored(a) - stored(b))));
    }
    const kind = a[offset + 3] === 255 && b[offset + 3] === 255 ? 'opaque' : 'partial';
    result[kind] = Math.max(result[kind], difference);
  }
  return result;
}

/** Reference: every segment, independent of the level of detail under test. */
const everySegmentPath: uPlot.Series.PathBuilder = (chart, seriesIndex, first, last) => uPlot.orient(chart, seriesIndex,
  (series, xValues, yValues, xScale, yScale, xToPosition, yToPosition, xOffset, yOffset, xDimension, yDimension, moveTo, lineTo) => {
    const stroke = new Path2D();
    let started = false;
    for (let index = first; index <= last; index++) {
      const x = xValues[index];
      const y = yValues[index];
      if (!Number.isFinite(x) || y == null || !Number.isFinite(y)) {
        if (!series.spanGaps || Number.isNaN(y)) started = false;
        continue;
      }
      const position = [xToPosition(x, xScale, xDimension, xOffset), yToPosition(y, yScale, yDimension, yOffset)] as const;
      if (started) lineTo(stroke, ...position);
      else { moveTo(stroke, ...position); started = true; }
    }
    return { stroke, fill: null, clip: null, band: null, gaps: [], flags: 0 };
  });

function plot(fixture: Fixture, gpu: boolean, host: HTMLElement, paths?: uPlot.Series.PathBuilder, alpha = 1): uPlot {
  const chart = new uPlot({ mode: 2, width: 500, height: 220, legend: { show: false }, cursor: { show: false },
    plugins: gpu ? [webglPlugin(fixture.ordered)] : [],
    scales: { x: { time: false, auto: false, range: [fixture.x.min, fixture.x.max] }, y: { auto: false, range: [fixture.y.min, fixture.y.max] } },
    axes: [{ show: false }, { show: false }],
    series: [{}, { stroke: '#34d399', alpha, width: 1.6, points: { show: false }, spanGaps: fixture.spanGaps,
      paths: paths ?? (fixture.ordered ? uPlot.paths.linear!() : everySegmentPath),
      facets: [{ scale: 'x', auto: false, sorted: fixture.ordered ? 1 : 0 }, { scale: 'y', auto: false, sorted: 0 }] }],
  }, [null, [fixture.xs, fixture.ys]] as unknown as uPlot.AlignedData, host);
  plots.push(chart);
  return chart;
}

function agreement(first: uPlot, second: uPlot): number {
  const width = first.ctx.canvas.width;
  const height = first.ctx.canvas.height;
  const a = first.ctx.getImageData(0, 0, width, height).data;
  const b = second.ctx.getImageData(0, 0, width, height).data;
  let total = 0;
  let matched = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (a[(y * width + x) * 4 + 3] < 180) continue;
    total++;
    let found = false;
    for (let dy = -2; dy <= 2 && !found; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = x + dx;
      const yy = y + dy;
      if (xx >= 0 && xx < width && yy >= 0 && yy < height && b[(yy * width + xx) * 4 + 3] >= 100) { found = true; break; }
    }
    if (found) matched++;
  }
  return total ? matched / total : 0;
}

async function run(): Promise<void> {
  if (running) return;
  running = true;
  plots.forEach(chart => chart.destroy()); plots = [];
  const charts = document.querySelector<HTMLDivElement>('#charts')!;
  charts.replaceChildren();
  const output = document.querySelector<HTMLPreElement>('#result')!;
  output.textContent = 'Checking…';
  const contexts: WebGL2RenderingContext[] = [];
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
    const context = original.apply(this, args);
    if (args[0] === 'webgl2' && context) contexts.push(context as WebGL2RenderingContext);
    return context;
  } as typeof original;
  const results: Record<string, unknown> = {};
  try {
    const pairs = fixtures.map(fixture => {
      const title = document.createElement('h3'); title.textContent = fixture.title; charts.append(title);
      const row = document.createElement('section'); charts.append(row);
      return [plot(fixture, false, row), plot(fixture, true, row)] as const;
    });
    await frame(); await frame();
    if (!contexts.length) throw new Error('WebGL 2 was not initialized; Canvas fallback cannot pass this check.');
    results.device = contexts[0].getParameter(contexts[0].RENDERER);
    for (const [index, pair] of pairs.entries()) {
      const score = Math.min(agreement(pair[0], pair[1]), agreement(pair[1], pair[0]));
      results[fixtures[index].title] = score;
      if (score < 0.97) throw new Error(`Canvas/WebGL geometry mismatch: ${fixtures[index].title} (${score})`);
    }
    // The level of detail must cover the same pixels as drawing every segment.
    for (const [name, dense] of [['dense', denseFixture()], ['denseCustomX', denseXyFixture()]] as const) {
      const denseTitle = document.createElement('h3'); denseTitle.textContent = dense.title; charts.append(denseTitle);
      const denseRow = document.createElement('section'); charts.append(denseRow);
      const everySegment = plot(dense, false, denseRow, everySegmentPath);
      const denseGpu = plot(dense, true, denseRow);
      // Just below full opacity the renderer blends every fragment instead of skipping covered pixels.
      const denseBlended = plot(dense, true, denseRow, undefined, 0.999);
      const denseCanvas = plot(dense, false, denseRow, xyPathBuilder(dense.ordered));
      await frame();
      const webgl = Math.min(agreement(everySegment, denseGpu), agreement(denseGpu, everySegment));
      const canvas = Math.min(agreement(everySegment, denseCanvas), agreement(denseCanvas, everySegment));
      results[`${name}Webgl`] = webgl;
      results[`${name}CanvasFallback`] = canvas;
      if (webgl < 0.97 || canvas < 0.97) throw new Error(`${dense.title} differs from every segment (${webgl}, ${canvas})`);
      const skipped = channelDifference(denseGpu, denseBlended);
      results[`${name}SkippedVsBlended`] = skipped;
      if (skipped.partial > 6 || skipped.opaque > 12) throw new Error(`${dense.title}: skipping covered pixels changed the curve (${skipped.partial}, ${skipped.opaque})`);
      [everySegment, denseGpu, denseBlended, denseCanvas].forEach(chart => { chart.destroy(); plots.splice(plots.indexOf(chart), 1); });
    }
    // Opaque curves reject their own fully covered pixels on the GPU; later curves stay on top.
    const layeredTitle = document.createElement('h3'); layeredTitle.textContent = 'Overlapping opaque clouds keep their order'; charts.append(layeredTitle);
    const layeredRow = document.createElement('section'); charts.append(layeredRow);
    const layered = [layeredClouds(false, layeredRow), layeredClouds(true, layeredRow)] as const;
    await frame();
    results.layeredCoverage = Math.min(agreement(layered[0], layered[1]), agreement(layered[1], layered[0]));
    results.layeredColour = colourAgreement(layered[0], layered[1], [[0x34, 0xd3, 0x99], [0x38, 0xbd, 0xf8]]);
    if ((results.layeredCoverage as number) < 0.97 || (results.layeredColour as number) < 0.97) {
      throw new Error(`Overlapping curves differ from Canvas (${results.layeredCoverage}, ${results.layeredColour})`);
    }
    // Just below full opacity the renderer blends every fragment; the depth pass must only skip covered pixels.
    const blended = layeredClouds(true, layeredRow, 0.999);
    await frame();
    results.layeredSkippedVsBlended = channelDifference(layered[1], blended);
    const { opaque, partial } = results.layeredSkippedVsBlended as { opaque: number; partial: number };
    if (partial > 6 || opaque > 12) throw new Error(`Skipping covered pixels changed the curves (${partial}, ${opaque})`);
    [...layered, blended].forEach(chart => { chart.destroy(); plots.splice(plots.indexOf(chart), 1); });
    const moving = pairs[2];
    moving.forEach(chart => {
      chart.setData([null, [fixtures[2].xs, fixtures[2].ys.map(value => value === null ? null : 8 - value)]] as unknown as uPlot.AlignedData, false);
      chart.setSize({ width: 430, height: 180 });
    });
    await frame();
    results.dataUpdateAndResize = Math.min(agreement(moving[0], moving[1]), agreement(moving[1], moving[0]));
    if ((results.dataUpdateAndResize as number) < 0.97) throw new Error('New data or resized GPU surface is incorrect.');
    moving.forEach(chart => chart.batch(() => {
      chart.setSeries(1, { show: false });
      chart.setScale('x', fixtures[2].x); chart.setScale('y', fixtures[2].y);
    }));
    const hidden = moving[1].ctx.getImageData(0, 0, moving[1].ctx.canvas.width, moving[1].ctx.canvas.height).data;
    results.hiddenSeriesCleared = !hidden.some((value, index) => index % 4 === 3 && value > 0);
    if (!results.hiddenSeriesCleared) throw new Error('Hidden GPU curve remains visible.');
    moving.forEach(chart => chart.batch(() => {
      chart.setSeries(1, { show: true });
      chart.setScale('x', fixtures[2].x); chart.setScale('y', fixtures[2].y);
    }));
    // More charts than typical per-page context limits must still use one context.
    const extraHost = document.createElement('div'); extraHost.hidden = true; charts.append(extraHost);
    const extra = Array.from({ length: 20 }, () => plot(fixtures[2], true, extraHost));
    await frame();
    results.contextsFor23Charts = contexts.length;
    if (contexts.length !== 1) throw new Error('GPU context was not shared.');
    extra.forEach(chart => { chart.destroy(); plots.splice(plots.indexOf(chart), 1); });
    if (contexts[0].getError() !== contexts[0].NO_ERROR) throw new Error('WebGL reported an error.');
    const loss = contexts[0].getExtension('WEBGL_lose_context');
    if (!loss) throw new Error('Cannot exercise context loss.');
    const lost = new Promise<void>(resolve => contexts[0].canvas.addEventListener('webglcontextlost', () => resolve(), { once: true }));
    loss.loseContext();
    await lost; await frame();
    results.contextLossFallback = pairs.every(pair => agreement(pair[0], pair[1]) > 0.99);
    if (!results.contextLossFallback) throw new Error('Canvas fallback lost chart data.');
    results.passed = true;
  } catch (error) { results.error = String(error); results.passed = false; }
  finally { HTMLCanvasElement.prototype.getContext = original; running = false; }
  output.textContent = JSON.stringify(results, null, 2);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(output.textContent);
}

document.querySelector('#run')!.addEventListener('click', () => void run());
Object.assign(window, { previewReady: true, runBenchmark: run });
