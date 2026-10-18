import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Color, PerspectiveCamera, Scene, Vector3 } from 'three';
import '../../../../src/index.css';
import PlotChartPanel from '../../../../src/components/session/PlotChartPanel';
import { defaultConfig } from '../../../../src/components/session/plot/flightOverviewPreset';
import { defaultSpatialConfig, inferAttitude, inferPosition } from '../../../../src/components/session/plot3d/config';
import { createMeterGrid, disposeSceneObject } from '../../../../src/components/session/plot3d/sceneObjects';
import { SceneSurface } from '../../../../src/components/session/plot3d/SceneSurface';
import { ChannelSampleBuffer, type ChannelSampleMap } from '../../../../src/data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotMessageOption } from '../../../../src/models/plot';
import type { SpatialCameraState } from '../../../../src/models/spatialPlot';
import { applyTheme } from '../../../../src/services/theme';

const contexts = new Set<WebGL2RenderingContext>();
const originalContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof originalContext>) {
  const context = originalContext.apply(this, args);
  if (args[0] === 'webgl2' && context) contexts.add(context as WebGL2RenderingContext);
  return context;
} as typeof originalContext;

const message = (name: string, fields: string[]): PlotMessageOption => ({ messageName: name, displayName: name,
  fields: fields.map(field => ({ channelKey: `${name}.${field}`, fieldKey: field, displayName: field })) });
const messages = [message('local_position', ['x', 'y', 'z']), message('attitude', ['roll', 'pitch', 'yaw']), message('vehicle_attitude', ['q[0]', 'q[1]', 'q[2]', 'q[3]'])];
const samples: ChannelSampleMap = {};
messages.forEach((message, group) => message.fields.forEach((field, component) => {
  const count = group === 0 ? 12001 : 24001;
  samples[field.channelKey] = ChannelSampleBuffer.from(Array.from({ length: count }, (_, index) => {
    const time = index / (count - 1) * 60, angle = time / 60 * Math.PI * 4;
    const values = group === 0 ? [18 * Math.cos(angle), 18 * Math.sin(angle), -time / 3]
      : group === 1 ? [0.3 * Math.sin(angle), 0.15 * Math.cos(angle), -angle]
        : [Math.cos(angle / 2), Math.sin(angle / 2) * 0.5, 0, Math.sin(angle / 2) * Math.sqrt(0.75)];
    return { sessionId: 'preview', channelKey: field.channelKey, timestampMs: (42 + time) * 1000, value: values[component] };
  }));
}));
let configs: PlotChartConfig[] = [
  { ...defaultConfig(true), id: 'combined', title: 'Trajectory + attitude', height: 470, dimension: '3d',
    selectedMessageName: messages[0].messageName, selectedChannelKeys: messages[0].fields.map(field => field.channelKey),
    spatial: { ...defaultSpatialConfig(false), position: inferPosition(messages[0]), attitude: inferAttitude(messages[1]), timeSeconds: 77 } },
  { ...defaultConfig(true), id: 'attitude', title: 'Attitude only', height: 470, dimension: '3d',
    spatial: { ...defaultSpatialConfig(false), attitude: inferAttitude(messages[2]), timeSeconds: 47 } },
];
let showCharts: (value: boolean) => void = () => {};
let setCamera: (id: string, camera: SpatialCameraState | null) => void = () => {};
export function Preview() {
  const [charts, setCharts] = useState(configs);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    showCharts = setVisible;
    setCamera = (id, camera) => setCharts(current => {
      configs = current.map(chart => chart.id === id ? { ...chart, spatial: { ...chart.spatial!, camera } } : chart);
      return configs;
    });
  }, []);
  return <main className="min-h-screen bg-slate-950 p-5 text-slate-200">
    <header className="mb-4 flex items-center justify-between gap-4"><div><h1 className="text-xl font-semibold">3D Plot</h1>
      <p className="mt-1 text-xs text-slate-400">Synthetic local XYZ + Euler / quaternion data · Actual React and WebGL rendering</p></div>
      <button id="run" className="rounded bg-emerald-600 px-3 py-2 text-xs text-white" onClick={() => void run()}>Run checks</button></header>
    <div id="charts" className="grid grid-cols-2 gap-4">
      {visible && charts.map(config => <div key={config.id} className="min-w-0 overflow-hidden rounded-lg border border-slate-700">
        <PlotChartPanel sessionId="preview" config={config} sampleMap={samples} messageOptions={messages}
          sessionStartedAtMs={0} timelineMode="source-relative" clearEpoch={0} onRemove={() => {}}
          onConfigChange={next => setCharts(current => { configs = current.map(chart => chart.id === next.id ? next : chart); return configs; })} />
      </div>)}
    </div>
    <pre id="result" className="mt-3 whitespace-pre-wrap text-xs text-slate-400" />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let i = 0; i < 120; i++) { if (check()) return; await frame(); } throw new Error('UI did not become ready'); }
const chart = (id: string) => document.querySelector<HTMLElement>(`[data-plot-chart-id="${id}"]`)!;
const canvas = (id: string) => chart(id).querySelector('canvas')!;
function digest(id: string) {
  const c = canvas(id), pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  let sum = 0, colors = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    sum = (sum + pixels[index] * 7 + pixels[index + 1] * 13 + pixels[index + 2] * 3) % 1000000007;
    if (pixels[index + 1] > 100 && pixels[index + 1] > pixels[index] * 1.3) colors++;
  }
  return { sum, colors };
}
function nosePixels(id: string) {
  const c = canvas(id), pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const r = pixels[index], g = pixels[index + 1], b = pixels[index + 2];
    if (r > 130 && g > 60 && r > g * 1.1 && g > b * 1.5) count++;
  }
  return count;
}
function markerDiameter(id: string) {
  const c = canvas(id), pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  const x = Math.floor(c.width / 2), y = Math.floor(c.height / 2), radius = Math.ceil(14 * devicePixelRatio);
  let count = 0;
  for (let row = y - radius; row <= y + radius; row++) {
    const index = (row * c.width + x) * 4;
    if (pixels[index + 1] > 100 && pixels[index + 1] > pixels[index] * 1.3) count++;
  }
  return count / devicePixelRatio;
}
function verifyMeterGrid() {
  const shared = SceneSurface.acquire(() => {}), scene = new Scene();
  const probe = document.createElement('canvas'); probe.width = probe.height = 256;
  const context = probe.getContext('2d')!, camera = new PerspectiveCamera(45, 1, 0.01, 100);
  scene.background = new Color('#000000');
  try {
    for (const [size, distance] of [[10, 5], [10000, 5], [10000, 10]]) {
      const grid = createMeterGrid(size, '#ffffff'); scene.add(grid);
      camera.position.set(0, 0, distance); camera.lookAt(0, 0, 0);
      shared.surface.draw(scene, camera, context, probe.width, probe.height);
      const pixels = context.getImageData(0, 0, probe.width, probe.height).data;
      const brightness = (x: number, y: number) => {
        const point = new Vector3(x, y, 0).project(camera);
        const col = Math.round((point.x + 1) * probe.width / 2), row = Math.round((1 - point.y) * probe.height / 2);
        let value = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          value = Math.max(value, pixels[((row + dy) * probe.width + col + dx) * 4]);
        }
        return value;
      };
      for (const coordinate of [-1, 0, 1]) {
        if (brightness(0.37, coordinate) < 100 || brightness(coordinate, 0.37) < 100) throw new Error(`Missing 1 m grid line at ${coordinate}, extent ${size}, view ${distance}`);
      }
      if (brightness(0.37, 0.5) > 5 || brightness(0.5, 0.37) > 5) throw new Error('Grid contains lines between metre marks');
      scene.remove(grid); disposeSceneObject(grid);
    }
  } finally { disposeSceneObject(scene); shared.release(); }
}
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
let running = false;
async function run() {
  if (running) return;
  running = true;
  const result: Record<string, unknown> = {};
  const assert = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
  try {
    await until(() => Boolean(chart('combined')?.querySelector('canvas'))); await settle();
    assert(!document.querySelector('[role="alert"]'), document.querySelector('[role="alert"]')?.textContent ?? 'Renderer failed');
    const initialContexts = [...contexts].filter(context => !context.isContextLost());
    assert(initialContexts.length === 1, '3D charts did not share one WebGL context');
    assert(chart('combined').querySelector('[aria-label="Grid spacing"]')?.textContent === 'Grid: 1 m', 'Trajectory grid spacing is not reported');
    assert(chart('attitude').querySelector('[aria-label="Grid spacing"]')?.textContent === 'Grid: 1 m', 'Attitude grid spacing is not reported');
    verifyMeterGrid(); result.meterGrid = true;
    const gl = initialContexts[0];
    result.device = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    const before = digest('combined');
    assert(before.colors > 200, 'No visible 3D geometry');
    const slider = chart('combined').querySelector<HTMLInputElement>('[type="range"]')!;
    change(slider, '55.25'); slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await settle();
    assert(configs[0].spatial?.timeSeconds === 55.25, 'Scrubbing did not save the selected instant');
    assert(digest('combined').sum !== before.sum, 'Scrubbing did not repaint geometry');
    result.scrub = true;
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Play 3D playback"]')!.click();
    const started = Number(slider.value); await settle(); await settle();
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Pause 3D playback"]')!.click();
    assert(Number(slider.value) > started, 'Playback did not advance'); result.playback = true;
    canvas('combined').dispatchEvent(new WheelEvent('wheel', { deltaY: -80, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    await settle(); assert(Boolean(configs[0].spatial?.camera), 'Orbit controls did not save the camera');
    const savedTime = configs[0].spatial!.timeSeconds, savedCamera = configs[0].spatial!.camera;
    flushSync(() => showCharts(false)); flushSync(() => showCharts(true));
    await until(() => Boolean(chart('combined')?.querySelector('canvas'))); await settle();
    assert(configs[0].spatial!.timeSeconds === savedTime && JSON.stringify(configs[0].spatial!.camera) === JSON.stringify(savedCamera),
      `Navigation lost view state: ${JSON.stringify({ savedTime, savedCamera, actual: configs[0].spatial })}`);
    result.navigation = true;
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Reset 3D view"]')!.click(); await settle();
    assert(configs[0].spatial?.camera === null, 'Reset did not clear the manual camera');
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Chart settings"]')!.click(); await settle();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    assert(dialog.getBoundingClientRect().right <= innerWidth, 'Settings overflow the window');
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Position"]')!, ''); await settle();
    assert(configs[0].spatial?.position === null && digest('combined').colors > 200, 'Attitude-only mode did not render');
    const attitudeView = digest('combined').sum;
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Position"]')!, 'local_position');
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Attitude"]')!, ''); await settle();
    assert(configs[0].spatial?.attitude === null && chart('combined').textContent?.includes('12,001 position frames')
      && digest('combined').sum !== attitudeView, 'Position-only mode did not render');
    const positionSlider = chart('combined').querySelector<HTMLInputElement>('[type="range"]')!;
    change(positionSlider, '42'); positionSlider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await settle();
    flushSync(() => setCamera('combined', { position: [0.45, 17.4, 0.45], target: [0, 18, 0] })); await settle();
    const nearDiameter = markerDiameter('combined');
    canvas('combined').dispatchEvent(new WheelEvent('wheel', { deltaY: 800, bubbles: true, cancelable: true })); await settle();
    const farDiameter = markerDiameter('combined');
    assert(nearDiameter >= 7 && nearDiameter <= 12 && Math.abs(nearDiameter - farDiameter) <= 1, `Position dot changed screen size: ${nearDiameter} → ${farDiameter}`);
    result.positionMarker = { nearDiameter, farDiameter };
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Reset 3D view"]')!.click(); await settle();
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Attitude"]')!, 'attitude'); await settle();
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Chart type"]')!, '2d');
    await until(() => Boolean(chart('combined')?.querySelector('.uplot'))); await settle();
    chart('combined').querySelector<HTMLButtonElement>('[aria-label="Chart settings"]')!.click(); await settle();
    change(document.querySelector<HTMLSelectElement>('[role="dialog"] [aria-label="Chart type"]')!, '3d');
    await until(() => Boolean(chart('combined')?.querySelector('canvas[aria-label]'))); await settle();
    assert(configs[0].dimension === '3d' && configs[0].selectedChannelKeys.length === 3, 'Switching dimension lost the chart configuration');
    result.modes = true;
    applyTheme('light'); await settle(); assert(digest('combined').sum !== before.sum, 'Theme failed');
    document.querySelector<HTMLElement>('#charts')!.style.gridTemplateColumns = 'minmax(0, 520px)'; await settle();
    assert(canvas('combined').width < 600 * devicePixelRatio, 'Chart did not resize');
    result.themeAndResize = true;
    applyTheme('dark'); document.querySelector<HTMLElement>('#charts')!.style.gridTemplateColumns = ''; await settle();
    const active = [...contexts].filter(context => !context.isContextLost());
    assert(active.every(context => context.getError() === context.NO_ERROR), 'WebGL reported an error');
    result.activeContexts = active.length; // One 3D context; the temporary 2D chart has been disposed.
    assert(active.length === 1, 'Unused graphics contexts remained active');
    const loss = active[0].getExtension('WEBGL_lose_context');
    assert(Boolean(loss), 'Cannot verify WebGL recovery');
    const lost = new Promise<void>(resolve => active[0].canvas.addEventListener('webglcontextlost', () => resolve(), { once: true }));
    loss!.loseContext(); await lost; await settle();
    assert(Boolean(document.querySelector('[role="alert"]')), 'Context loss was not shown');
    const restored = new Promise<void>(resolve => active[0].canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true }));
    loss!.restoreContext(); await restored; await settle();
    assert(!document.querySelector('[role="alert"]') && digest('combined').colors > 200, 'Context restoration lost the scene');
    result.graphicsRecovery = true;
    const physicalZoom: Record<string, { nearPixels: number; farPixels: number }> = {};
    for (const id of ['combined', 'attitude']) {
      const cursor = chart(id).querySelector<HTMLInputElement>('[type="range"]')!;
      change(cursor, '42'); cursor.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await settle();
      const north = id === 'combined' ? 18 : 0;
      flushSync(() => setCamera(id, { position: [0.45, north - 0.6, 0.45], target: [0, north, 0] })); await settle();
      const nearPixels = nosePixels(id);
      const rect = canvas(id).getBoundingClientRect();
      canvas(id).dispatchEvent(new WheelEvent('wheel', { deltaY: 800, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true }));
      await settle();
      const farPixels = nosePixels(id);
      assert(nearPixels > 10 && farPixels > 0 && nearPixels > farPixels * 1.2, `${id} model did not shrink when zooming out: ${nearPixels} → ${farPixels}`);
      physicalZoom[id] = { nearPixels, farPixels };
      chart(id).querySelector<HTMLButtonElement>('[aria-label="Reset 3D view"]')!.click(); await settle();
    }
    result.physicalZoom = physicalZoom;
    // Leave the combined view partway through the trajectory for visual inspection.
    const finalSlider = chart('combined').querySelector<HTMLInputElement>('[type="range"]')!;
    change(finalSlider, '77'); finalSlider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await settle();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  running = false;
  document.querySelector('#result')!.textContent = JSON.stringify(result, null, 2);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
