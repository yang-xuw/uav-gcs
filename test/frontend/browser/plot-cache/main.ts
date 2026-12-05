import 'uplot/dist/uPlot.min.css';
import '../../../../src/index.css';
import { ChannelSampleBuffer } from '../../../../src/data/ChannelSampleBuffer';
import { PlotController } from '../../../../src/components/session/plot/PlotController';
import type { PlotRuntime } from '../../../../src/components/session/plot/runtime';
import { defaultConfig } from '../../../../src/components/session/plot/flightOverviewPreset';
import { DETAIL_SAMPLES_PER_COLUMN } from '../../../../src/components/session/plot/lineDetail';

interface Fixture { name: string; series: Record<string, [number, number][]>; }
const contexts: WebGL2RenderingContext[] = [];
const original = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
  const context = original.apply(this, args);
  if (args[0] === 'webgl2' && context) contexts.push(context as WebGL2RenderingContext);
  return context;
} as typeof original;
const dataPath = new URLSearchParams(location.search).get('data');
const fixture: Fixture = dataPath ? await fetch(dataPath).then(response => {
  if (!response.ok) throw new Error(`Cannot load fixture: ${response.status}`);
  return response.json();
}) : { name: 'Synthetic full-resolution data', series: Object.fromEntries(Array.from({ length: 4 }, (_, channel) => [
  `motors[${channel}]`, Array.from({ length: 60_003 }, (_, index) => [index * 0.625, Math.sin(index / (40 + channel)) + channel]),
])) };
const fields = Object.keys(fixture.series).map(key => ({ channelKey: key, fieldKey: key, displayName: key }));
const map = Object.fromEntries(Object.entries(fixture.series).map(([key, samples]) => [key, ChannelSampleBuffer.from(
  samples.map(([timestampMs, value]) => ({ sessionId: 'preview', channelKey: key, timestampMs, value })),
)]));
const wrapper = document.querySelector<HTMLDivElement>('#wrapper')!;
const controller = new PlotController(wrapper, document.querySelector<HTMLDivElement>('#plot')!, {
  sessionId: 'preview', config: { ...defaultConfig(true), height: 540, selectedChannelKeys: fields.map(field => field.channelKey) },
  fields, sampleMap: map, sessionStartedAtMs: 0, timelineMode: 'source-relative', clearEpoch: 0,
}, { config: () => {}, cursor: () => {} });
// This test inspects the actual uPlot data delivered by the production controller.
const runtime = (controller as unknown as { runtime: PlotRuntime }).runtime;
document.querySelector('#title')!.textContent = fixture.name;
document.querySelector('#counts')!.textContent = fields.map(field => `${field.displayName}: ${map[field.channelKey].length.toLocaleString()} samples`).join(' · ');
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); }
let running = false;
async function run() {
  if (running) return;
  running = true;
  const result: Record<string, unknown> = {};
  const assert = (value: boolean, reason: string) => { if (!value) throw new Error(reason); };
  try {
    await settle(); controller.resetZoom(); await settle();
    const plot = runtime.plot!, data = runtime.data!;
    assert(contexts.length === 1, 'The plot did not initialize WebGL');
    const gl = contexts[0];
    result.device = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    result.sourceSamples = Object.fromEntries(fields.map(field => [field.channelKey, map[field.channelKey].length]));
    for (let index = 0; index < fields.length; index++) {
      const [xs] = data[index + 1] as unknown as number[][];
      assert(xs.length === map[fields[index].channelKey].length, 'The full view dropped source samples');
    }
    // Each frame uploads only the points drawn for its view, about four per pixel column.
    let largestUpload = 0;
    const upload = gl.bufferSubData.bind(gl);
    gl.bufferSubData = ((...args: Parameters<typeof gl.bufferSubData>) => {
      const source = args[2] as ArrayBufferView;
      largestUpload = Math.max(largestUpload, source.byteLength);
      return upload(...args);
    }) as typeof gl.bufferSubData;
    const width = plot.scales.x.max! - plot.scales.x.min!;
    let narrowWidth = width;
    const durations: number[] = [];
    const rect = plot.over.getBoundingClientRect();
    for (const deltaY of [...Array(12).fill(-40), ...Array(12).fill(40)] as number[]) {
      const started = performance.now();
      wrapper.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
      await settle(); durations.push(performance.now() - started);
      narrowWidth = Math.min(narrowWidth, plot.scales.x.max! - plot.scales.x.min!);
      assert(runtime.data === data, 'Zoom replaced full source arrays');
      for (let index = 1; index < data.length; index++) assert(runtime.data![index] === data[index], 'Zoom changed point density');
    }
    gl.bufferSubData = upload;
    result.zoomFrames = durations.length;
    result.meanTwoFramesMs = durations.reduce((a, b) => a + b, 0) / durations.length;
    result.largestUploadBytes = largestUpload;
    const limit = (DETAIL_SAMPLES_PER_COLUMN * Math.round(plot.bbox.width) + 2) * 16;
    assert(largestUpload <= limit, `A zoom frame uploaded ${largestUpload} bytes; the width allows ${limit}`);
    const finalWidth = plot.scales.x.max! - plot.scales.x.min!;
    assert(narrowWidth < width / 2 && finalWidth > narrowWidth * 2, 'The view did not zoom in and back out');
    result.timeSpans = { full: width, narrow: narrowWidth, final: finalWidth };
    assert(gl.getError() === gl.NO_ERROR, 'WebGL reported an error');
    const pixels = plot.ctx.getImageData(plot.bbox.left, plot.bbox.top, plot.bbox.width, plot.bbox.height).data;
    let curvePixels = 0;
    for (let index = 0; index < pixels.length; index += 4) if (pixels[index + 1] > 100 && pixels[index + 3] > 0) curvePixels++;
    assert(curvePixels > 100, 'No visible curve pixels');
    result.curvePixels = curvePixels; result.passed = true;
  } catch (error) { result.error = String(error); result.passed = false; }
  running = false;
  document.querySelector('#result')!.textContent = JSON.stringify(result, null, 2);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (value: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
document.querySelector('#run')!.addEventListener('click', () => void run());
Object.assign(window, { previewReady: true, runBenchmark: run });
