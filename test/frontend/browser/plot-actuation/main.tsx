import { mockIPC } from '@tauri-apps/api/mocks';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Scene } from 'three';
import '@src/index.css';
import Plot3DChart from '@src/components/session/plot3d/Plot3DChart';
import { SceneSurface } from '@src/components/session/scene/SceneSurface';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';
import { defaultActuationConfig, inferMotorCommand, inferServoCommand, inferVectorCommand } from '@src/components/session/plot3d/actuation/config';
import { ChannelSampleBuffer, type ChannelSampleMap } from '@src/data/ChannelSampleBuffer';
import type { PlotChartConfig } from '@src/models/plot';
import { geometryFromParameters } from '@src/services/mavlink/hammer/actuators/geometry';
import { createParameterProfile } from '@src/services/mavlink/hammer/parameters/profile';
import { applyTheme } from '@src/services/theme';
import { useSessionStore } from '@src/store/useSessionStore';
import { actuatorParameters } from '../../fixtures/actuators';
import { hammerTelemetryChannels, hammerTelemetrySamples } from '../../fixtures/hammerTelemetry.generated';

const options = new URLSearchParams(location.search);
const scenes = new WeakMap<HTMLCanvasElement, Scene>(), draw = SceneSurface.prototype.draw;
SceneSurface.prototype.draw = function (...args) { scenes.set(args[2].canvas, args[0]); draw.apply(this, args); };
applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
const geometry = geometryFromParameters(actuatorParameters());
const messages = buildMessageOptions(hammerTelemetryChannels, {});
const named = (name: string) => messages.find(message => message.sourceMessageName === name)!;
const control = {
  ...defaultActuationConfig(),
  thrust: inferVectorCommand(named('HAMMER_THRUST_TORQUE_SETPOINT'), 'thrust'),
  torque: inferVectorCommand(named('HAMMER_THRUST_TORQUE_SETPOINT'), 'torque'),
  motors: inferMotorCommand(named('HAMMER_MOTOR_SETPOINT')),
  servos: inferServoCommand(named('HAMMER_SERVO_SETPOINT')),
};
const samples: ChannelSampleMap = Object.fromEntries(hammerTelemetrySamples.map(sample => [sample.channelKey,
  ChannelSampleBuffer.from(Array.from({ length: 501 }, (_, index) => {
    const time = index / 50;
    const field = sample.channelKey.split('.').at(-1)!;
    const motor = sample.channelKey.includes('HAMMER_MOTOR_SETPOINT');
    const servo = sample.channelKey.includes('HAMMER_SERVO_SETPOINT');
    let value = sample.value;
    if (field === 'time_boot_ms') value = 1000 + Math.min(index, 450) * 20;
    else if (field === 'count') value = time < 2 ? 0 : motor ? 4 : 3;
    else if (motor && field === 'unit') value = time >= 7 ? 1 : 0;
    else if (motor && field.startsWith('value_')) value = (.45 + .2 * Math.sin(time + Number(field.slice(6)))) * (time >= 7 ? 6000 : 1);
    else if (servo && field.startsWith('angle_')) value = .6 * Math.sin(time + Number(field.slice(6)) * .7);
    else if (field === 'thrust_0') value = .25 * Math.sin(time);
    else if (field === 'thrust_1') value = .1 * Math.cos(time);
    else if (field === 'torque_0') value = 2 * Math.sin(time);
    else if (field === 'torque_1') value = 1.5 * Math.cos(time);
    if (time < 2 && (field.startsWith('thrust_') || field.startsWith('torque_'))) value = 0;
    return { ...sample, timestampMs: 100000 + index * 20, value };
  })),
]));
const store = useSessionStore.getState();
store.addSession({ id: 'control-preview', name: 'Flight replay', parser: { id: 'mavlink' }, transport: { kind: 'file', path: '/flight.ugs', readOnly: true } });
store.setSessionStatusLocally('control-preview', 'ready');
let modelReads = 0;
mockIPC(command => {
  if (command === 'plugin:dialog|open') return '/tmp/airframe.json';
  if (command === 'read_parameter_profile') { modelReads++; return JSON.stringify(createParameterProfile(actuatorParameters(), 'geometry', 'all')); }
  throw new Error(`Unexpected command: ${command}`);
});
let configs: PlotChartConfig[] = [
  { ...defaultConfig(true), id: 'model', title: 'Configured airframe', dimension: '3d', height: 460,
    spatial: { ...defaultSpatialConfig(false), timeSeconds: 104, actuation: { ...control, model: 'actuator',
      geometry: { geometry, label: 'Hammer geometry', capturedAt: '2026-10-25T00:00:00Z', metadataHash: null } } } },
  { ...defaultConfig(true), id: 'generic', title: 'Quadrotor(default)', dimension: '3d', height: 460,
    spatial: { ...defaultSpatialConfig(false), timeSeconds: 104, actuation: { ...control } } },
];
let setVisible: (visible: boolean) => void = () => {};
let setTelemetryAvailable: (available: boolean) => void = () => {};
const emptySamples: ChannelSampleMap = {};
export function Preview() {
  const [charts, setCharts] = useState(configs);
  const [visible, visibility] = useState(true);
  const [telemetryAvailable, telemetry] = useState(true);
  useEffect(() => { setVisible = visibility; setTelemetryAvailable = telemetry; }, []);
  return <main className="min-h-screen bg-slate-950 p-4 text-slate-200">
    <header className="mb-4 flex items-center gap-4"><strong className="text-emerald-400">UAV GCS</strong><span className="text-sm text-slate-400">Plot · Actuator targets</span></header>
    <div id="charts" className="grid grid-cols-2 gap-4">
      {visible && charts.map(config => <div key={config.id} className="min-w-0 overflow-hidden rounded-lg border border-slate-700">
        <Plot3DChart sessionId="control-preview" config={config} sampleMap={telemetryAvailable ? samples : emptySamples} messageOptions={messages}
          timelineMode="source-relative" sessionStartedAtMs={0} clearEpoch={0} sourceReady generation={0}
          onRemove={() => {}} onConfigChange={next => setCharts(current => {
            configs = current.map(chart => chart.id === next.id ? next : chart); return configs;
          })} />
      </div>)}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let i = 0; i < 180; i++) { if (check()) return; await frame(); } throw new Error('3D view did not become ready'); }
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
const chart = (id: string) => document.querySelector<HTMLElement>(`[data-plot-chart-id="${id}"]`)!;
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!;
function seek(id: string, time: number) {
  const slider = chart(id).querySelector<HTMLInputElement>('input[type="range"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, String(time));
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  slider.dispatchEvent(new Event('pointerup', { bubbles: true }));
}
function digest(id: string) {
  const canvas = chart(id).querySelector('canvas')!;
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  let hash = 0, colors = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    hash = (hash + pixels[i] * 7 + pixels[i + 1] * 13 + pixels[i + 2] * 3) % 1000000007;
    if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 90) colors++;
  }
  return { hash, colors };
}
function assertModelVisible() {
  const root = chart('model');
  const scene = scenes.get(root.querySelector('canvas')!)!;
  assert(scene.getObjectByName('plot-airframe')?.visible, 'Missing targets hid the entire airframe');
  const motors = scene.getObjectByName('actuator-model')!.children.filter(child => child.userData.owner?.kind === 'motor');
  assert(motors.length === geometry.motors.length && motors.every(motor => motor.visible), 'Missing targets hid rotors or arms');
  assert(!root.querySelector('.actuator-label:not([hidden])'), 'Plot exposed actuator number labels');
  assert(root.querySelectorAll('.actuator-axis-label:not([hidden])').length === 3, 'Plot lost its body axes');
}
async function run() {
  const result: Record<string, unknown> = {};
  try {
    await until(() => Boolean(chart('model')?.querySelector('canvas')));
    await settle();
    assert(!document.querySelector('[role="alert"]'), 'A renderer failed');
    seek('model', 100); await settle();
    assertModelVisible();
    assert(chart('model').textContent?.includes('No active servos'), 'Inactive servo count was not preserved');
    assert(chart('model').textContent?.includes('affected joints shown at neutral angles'), 'Neutral joint preview was not identified');
    setTelemetryAvailable(false); await settle();
    assertModelVisible();
    assert(chart('model').textContent?.includes('Unavailable'), 'Missing data was replaced with zero targets');
    setTelemetryAvailable(true); await settle(); seek('model', 104); await settle();
    result.inactiveAndMissingTargets = true;
    const before = digest('model');
    assert(before.colors > 100 && digest('generic').colors > 100, 'The actual 3D scene is blank');
    const values = chart('model').querySelector('[aria-label="Actuator targets"]')!.textContent;
    seek('model', 105.5); await settle();
    assert(digest('model').hash !== before.hash, 'Scrubbing did not update the model');
    assert(chart('model').querySelector('[aria-label="Actuator targets"]')!.textContent !== values, 'Target values did not follow the cursor');
    seek('model', 108); await settle();
    assert(chart('model').textContent?.includes('rpm'), 'RPM units were lost');
    seek('model', 110); await settle();
    assert(chart('model').textContent?.includes('Unavailable'), 'Repeated old samples remained fresh');
    assertModelVisible();
    seek('model', 104); await settle();
    result.timelineAndUnits = true;
    chart('generic').querySelector<HTMLButtonElement>('button[aria-label="Chart settings"]')!.click(); await settle();
    const settings = document.querySelector('[role="dialog"][aria-label="Chart settings"]')!;
    button(settings, 'Load model…').click();
    await until(() => modelReads > 0 && chart('generic').textContent!.includes('airframe.json'));
    const modelChoice = settings.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!;
    modelChoice.value = 'default:quadrotor'; modelChoice.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    assert(chart('generic').textContent?.includes('Quadrotor(default)'), 'Generic fallback was not selectable');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
    result.fileGeometryAndFallback = true;
    for (const theme of ['light', 'dark'] as const) {
      applyTheme(theme); await settle(); assert(digest('model').colors > 100, 'Theme hid the model'); assertModelVisible();
    }
    const grid = document.getElementById('charts')!;
    grid.style.gridTemplateColumns = '1fr'; grid.style.maxWidth = '620px'; await settle();
    assert(chart('model').scrollWidth <= Math.ceil(chart('model').getBoundingClientRect().width), 'Narrow chart overflows');
    grid.style.gridTemplateColumns = ''; grid.style.maxWidth = '';
    setVisible(false); await settle(); setVisible(true); await settle();
    assert(configs[0].spatial?.actuation?.geometry?.geometry.motors.length === 4, 'Leaving the view lost model geometry');
    applyTheme(options.get('theme') === 'light' ? 'light' : 'dark'); await settle();
    if (options.has('inactive')) { seek('model', 100); seek('generic', 100); await settle(); }
    assertModelVisible();
    result.themesAndLifecycle = true;
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (value: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { runBenchmark: run });
