import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import PlotPanel from '../../../../src/components/session/PlotPanel';
import DecodedMessagesPanel from '../../../../src/components/session/DecodedMessagesPanel';
import { defaultConfig } from '../../../../src/components/session/plot/flightOverviewPreset';
import { defaultSpatialConfig } from '../../../../src/components/session/plot3d/config';
import { getSessionAnalysis } from '../../../../src/services/sessionAnalysis';
import { ChannelSampleBuffer } from '../../../../src/data/ChannelSampleBuffer';
import type { SessionMessageQueryRequest } from '../../../../src/models/session';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { applyTheme } from '../../../../src/services/theme';

const activeWorkers = new Set<Worker>();
const computed: { key: string; count: number; min: number; max: number }[] = [];
const OriginalWorker = window.Worker;
window.Worker = class extends OriginalWorker {
  constructor(url: URL | string, options?: WorkerOptions) {
    super(url, options); activeWorkers.add(this);
    this.addEventListener('message', event => {
      for (const result of event.data.results ?? []) {
        const numbers: Float64Array = result.numbers;
        let min = Infinity, max = -Infinity;
        for (let i = 1; i < numbers.length; i += 2) if (Number.isFinite(numbers[i])) { min = Math.min(min, numbers[i]); max = Math.max(max, numbers[i]); }
        computed.push({ key: result.key, count: numbers.length / 2, min, max });
      }
    });
  }
  terminate() { activeWorkers.delete(this); super.terminate(); }
};

const store = useSessionStore.getState();
store.addSession({ id: 'analysis-preview', name: 'Analysis', parser: { id: 'hlog' }, transport: { kind: 'file', path: '/synthetic.hlog', readOnly: true } });
store.setParserDescriptors([{ id: 'hlog', displayName: 'HLOG', sourceKind: 'file', fileExtensions: ['hlog'], capabilities: {
  decodedView: true, numericChannels: true, txTemplates: false, protocolPanel: null, messageHistory: true,
} }]);
const groups = [
  { name: 'position', fields: ['x', 'y', 'z'], count: 40001, value: (t: number) => [t / 50, Math.sin(t / 30) * 15, -t / 30] },
  { name: 'target', fields: ['x'], count: 20001, value: (t: number) => [t / 50 + 2] },
  { name: 'attitude', fields: ['roll', 'pitch', 'yaw'], count: 80001, value: (t: number) => [0.3 * Math.sin(t / 20), 0.15 * Math.cos(t / 20), t / 20] },
];
const sourceSamples = Object.fromEntries(groups.flatMap(group => group.fields.map((field, component) => {
  const key = `${group.name}.${field}`;
  return [key, ChannelSampleBuffer.from(Array.from({ length: group.count }, (_, index) => {
    const time = index / (group.count - 1) * 400;
    return { sessionId: 'analysis-preview', channelKey: key, timestampMs: (42 + time) * 1000, value: group.value(time)[component] };
  }))];
})));
store.applyChannelDescriptors(groups.flatMap(group => group.fields.map(field => ({ sessionId: 'analysis-preview', channelKey: `${group.name}.${field}`,
  displayName: field, sourceMessageName: group.name, sourceFieldKey: field, unit: group.name === 'attitude' ? 'rad' : 'm' }))));
store.applyDecodedMessages(groups.map(group => ({ sessionId: 'analysis-preview', messageKey: group.name, messageName: group.name, timestampMs: 442000,
  fields: group.fields.map((field, index) => ({ kind: 'number' as const, key: field, value: group.value(400)[index] })), meta: { recordCount: group.count } })));
useSessionStore.setState({ channelSamplesBySession: { 'analysis-preview': sourceSamples }, sessionGenerationById: { 'analysis-preview': 1 }, sessionStatusById: { 'analysis-preview': 'ready' } });
store.updatePlotUi('analysis-preview', current => ({ ...current, layoutMode: 'grid', charts: [
  { ...defaultConfig(true), id: 'time', title: 'Position', height: 360, selectedMessageName: 'position', selectedChannelKeys: ['position.x', 'position.y'] },
  { ...defaultConfig(true), id: 'spatial', height: 440, dimension: '3d', spatial: { ...defaultSpatialConfig(false),
    position: { messageName: 'position', x: 'position.x', y: 'position.y', z: 'position.z', frame: 'ned', unit: 'm' },
    attitude: { messageName: 'attitude', kind: 'euler', roll: 'attitude.roll', pitch: 'attitude.pitch', yaw: 'attitude.yaw', frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world', unit: 'rad' },
  } },
] }));
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string, args: { request: SessionMessageQueryRequest }) => {
  if (command !== 'query_session_message') throw new Error(`Unexpected IPC ${command}`);
  const request = args.request, group = groups.find(group => group.name === request.messageKey)!;
  const step = 400_000_000 / (group.count - 1);
  const index = Math.min(group.count - 1, Math.max(0, request.recordIndex ?? Math.floor(((request.timestampUs ?? 42_000_000) - 42_000_000) / step)));
  const time = index / (group.count - 1) * 400, timestampUs = 42_000_000 + index * step;
  return { recordIndex: index, recordCount: group.count, timestampUs, firstTimestampUs: 42_000_000, lastTimestampUs: 442_000_000,
    message: { sessionId: 'analysis-preview', messageKey: group.name, messageName: group.name, timestampMs: timestampUs / 1000,
      fields: group.fields.map((field, component) => ({ kind: 'number', key: field, value: group.value(time)[component] })) } };
} } });

export function Preview() {
  const [page, setPage] = useState<'plot' | 'messages' | 'closed'>('plot');
  return <main className="flex h-screen flex-col bg-slate-950 text-slate-200">
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-slate-800 px-4 text-xs"><span className="font-semibold text-emerald-400">Plot analysis · 380,007 samples</span>
      <button id="plot-page" onClick={() => setPage('plot')}>Plot</button><button id="messages-page" onClick={() => setPage('messages')}>Messages</button>
      <button id="close-page" onClick={() => setPage('closed')}>Close views</button><pre id="result" className="ml-auto max-w-[700px] truncate text-2xs" /></header>
    <div className="min-h-0 flex-1">{page === 'plot' ? <PlotPanel sessionId="analysis-preview" /> : page === 'messages' ? <DecodedMessagesPanel sessionId="analysis-preview" /> : <p>Views closed</p>}</div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean, label: string) { for (let i = 0; i < 900; i++) { if (check()) return; await frame(); } throw new Error(label); }
const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (name: string, root: ParentNode = document) => root.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
const textButton = (text: string) => [...document.querySelectorAll('button')].find(button => button.textContent === text)!;
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
function drag(element: HTMLElement, from: number, to: number, y: number) {
  element.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: from, clientY: y, bubbles: true, cancelable: true }));
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: to, clientY: y, bubbles: true }));
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: to, clientY: y, bubbles: true }));
}
async function run() {
  const result: Record<string, unknown> = {};
  const assert = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
  try {
    await until(() => Boolean(find('[data-plot-chart-id="time"] .u-over') && find('canvas[aria-label="3D trajectory and attitude"]')), 'Charts failed to load'); await settle();
    const chart = () => find('[data-plot-chart-id="time"]');
    assert(!textButton('Measure interval…'), 'Measurement is not collapsed');
    assert(!button('Remove chart', chart()).closest('[role="dialog"]'), 'Delete is still inside a menu');
    button('Analysis tools').click(); await settle(); textButton('Link time across views').click(); button('Analysis tools').click(); await settle();
    const analysis = getSessionAnalysis('analysis-preview');
    const over = chart().querySelector<HTMLElement>('.u-over')!, rect = over.getBoundingClientRect();
    const x = rect.left + rect.width / 3, y = rect.top + rect.height / 2;
    drag(over, x, x, y); await settle();
    assert(analysis.playback.getSnapshot().timeSeconds! > 150, 'Chart click did not seek the shared clock');
    assert(!find('[aria-label="3D playback time"]'), 'Linked 3D chart has a competing playback slider');
    const handle = button('Time cursor', chart()), handleRect = handle.getBoundingClientRect();
    drag(handle, handleRect.left + handleRect.width / 2, rect.left + rect.width * 0.6, rect.top + 5); await settle();
    assert(analysis.playback.getSnapshot().timeSeconds! > 250, 'Time handle did not scrub');
    const time = analysis.playback.getSnapshot().timeSeconds;
    drag(over, rect.left + 80, rect.left + 100, y); await settle();
    assert(analysis.playback.getSnapshot().timeSeconds === time, 'Panning changed the selected time');
    result.linkedGestures = true;

    button('Chart settings', chart()).click(); await settle(); textButton('Measure interval…').click(); await settle();
    drag(over, rect.left + rect.width * 0.25, rect.left + rect.width * 0.55, y);
    await until(() => Boolean(find('[aria-label="Interval statistics"] tbody tr')), 'Statistics did not finish');
    const measurement = useSessionStore.getState().plotUiBySession['analysis-preview'].charts[0].measurementRange!;
    assert(measurement.max > measurement.min, 'Interval was not saved');
    const row = find('[aria-label="Interval statistics"] tbody tr');
    const first = Math.max(0, Math.ceil((measurement.min - 42) * 100)), last = Math.min(40000, Math.floor((measurement.max - 42) * 100));
    const count = Number(row.children[1].textContent!.replaceAll(',', ''));
    assert(count === last - first + 1, `Statistics count ${count} disagrees with full samples ${last - first + 1}`);
    result.intervalSamples = count;

    for (const name of ['Time cursor', 'Interval start', 'Interval end']) {
      const marker = button(name, chart()), bounds = marker.getBoundingClientRect();
      const center = bounds.left + bounds.width / 2, lineY = bounds.top + bounds.height * 0.7;
      const hit = document.elementFromPoint(center + 6, lineY) as HTMLElement;
      assert(hit?.closest('[data-analysis-handle]') === marker, `${name} cannot be grabbed beside its line body`);
      assert(bounds.height >= rect.height - 1, `${name} does not span the chart height`);
      drag(hit, center + 6, center + 30, lineY); await settle();
      const moved = marker.getBoundingClientRect();
      assert(Math.abs(moved.left + moved.width / 2 - center - 24) < 1, `${name} jumped to the grab position`);
    }
    const selected = analysis.playback.getSnapshot().timeSeconds!;
    analysis.seek(analysis.getSnapshot().interval!.min); await settle();
    const tTag = button('Time cursor', chart()).querySelector('.plot-analysis-marker-tag')!.getBoundingClientRect();
    const aTag = button('Interval start', chart()).querySelector('.plot-analysis-marker-tag')!.getBoundingClientRect();
    assert(aTag.top >= tTag.bottom || tTag.top >= aTag.bottom, 'Coincident marker labels overlap');
    analysis.seek(selected); await settle();
    result.fullHeightMarkers = true;

    button('Chart settings', chart()).click(); await settle(); textButton('Add calculated curve…').click(); await settle();
    change(find<HTMLInputElement>('[aria-label="Calculated curve name"]'), 'Position error');
    change(find<HTMLInputElement>('[aria-label="Calculated curve unit"]'), 'm');
    change(find<HTMLSelectElement>('[aria-label="Input A"]'), 'position.x');
    change(find<HTMLSelectElement>('[aria-label="Input B"]'), 'target.x');
    textButton('Add curve').click(); await until(() => computed.length > 0, 'Calculation worker did not return'); await settle();
    assert(Math.abs(computed[0].min + 2) < 1e-10 && Math.abs(computed[0].max + 2) < 1e-10 && computed[0].count === 40001, `Incorrect derived samples: ${JSON.stringify(computed)}`);
    textButton('Done').click(); await settle();
    await until(() => [...document.querySelectorAll('[aria-label="Interval statistics"] tbody tr')].some(row => row.textContent?.includes('Position error')), 'Derived curve did not join interval statistics');
    result.derived = computed[0];
    assert(useSessionStore.getState().channelSamplesBySession['analysis-preview'] === sourceSamples, 'Analysis rewrote source samples');

    analysis.seek(150.125); await settle(); find<HTMLButtonElement>('#messages-page').click();
    await until(() => Boolean(find('[aria-label="Message timeline"]')), 'Messages did not load'); await settle();
    assert(Number(find<HTMLInputElement>('[aria-label="Message timeline"]').value) === 150125000, 'Messages lost the selected plot time');
    change(find<HTMLInputElement>('[aria-label="Message timeline"]'), '55000000');
    find('[aria-label="Message timeline"]').dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await settle();
    assert(analysis.playback.getSnapshot().timeSeconds === 55, 'Messages did not seek the shared clock');
    find<HTMLButtonElement>('#plot-page').click(); await until(() => Boolean(find('[aria-label="Linked playback time"]')), 'Plot did not return'); await settle();
    assert(Number(find<HTMLInputElement>('[aria-label="Linked playback time"]').value) === 55, 'Page navigation lost time');
    result.messageLink = true;
    find<HTMLButtonElement>('#close-page').click(); await settle();
    assert(activeWorkers.size === 0, 'Closing views retained analysis workers'); result.workerCleanup = true;
    find<HTMLButtonElement>('#plot-page').click(); await until(() => Boolean(find('canvas[aria-label="3D trajectory and attitude"]')), '3D failed to return'); await settle();
    const darkMarker = getComputedStyle(button('Time cursor', chart())).color;
    applyTheme('light'); await settle();
    assert(getComputedStyle(button('Time cursor', chart())).color !== darkMarker, 'Marker colors did not adapt to the light theme');
    applyTheme('dark'); await settle();
    const legend = chart().querySelector<HTMLElement>('[data-plot-legend]')!, legendBounds = legend.getBoundingClientRect();
    const lineBounds = button('Time cursor', chart()).getBoundingClientRect();
    const legendHit = document.elementFromPoint(lineBounds.left + lineBounds.width / 2, legendBounds.top + legendBounds.height / 2);
    assert(legend.contains(legendHit), 'The marker hit area blocks legend controls');
    assert(!find('[role="alert"]'), find('[role="alert"]')?.textContent ?? 'UI error');
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  find('#result').textContent = JSON.stringify(result);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
