import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Scene } from 'three';
import '@src/index.css';
import Plot3DChart from '@src/components/session/plot3d/Plot3DChart';
import { SceneSurface } from '@src/components/session/scene/SceneSurface';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import { defaultSpatialConfig, inferAttitude, inferPosition } from '@src/components/session/plot3d/config';
import { desiredMetadata } from '@src/components/session/plot3d/desired/config';
import { defaultActuationConfig, inferServoCommand } from '@src/components/session/plot3d/actuation/config';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { ChannelSampleBuffer, type ChannelSampleMap } from '@src/data/ChannelSampleBuffer';
import type { PlotChartConfig } from '@src/models/plot';
import { applyTheme } from '@src/services/theme';
import { useSessionStore } from '@src/store/useSessionStore';
import { tuningTelemetryChannels } from '../../fixtures/tuningTelemetry.generated';
import { hammerTelemetryChannels } from '../../fixtures/hammerTelemetry.generated';
import { actuatorParameters } from '../../fixtures/actuators';
import { geometryFromParameters } from '@src/services/mavlink/hammer/actuators/geometry';

const options = new URLSearchParams(location.search), live = options.has('live'), startedAt = live ? Date.now() - 50000 : 0;
applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
useSessionStore.getState().addSession({ id: 'desired-preview', name: 'Flight', parser: { id: 'mavlink' },
  transport: live ? { kind: 'tcp-client', host: 'localhost', port: 5760 } : { kind: 'file', path: '/flight.ugs', readOnly: true } });
useSessionStore.getState().setSessionStatusLocally('desired-preview', live ? 'connected' : 'ready');
const channels = [...tuningTelemetryChannels, ...hammerTelemetryChannels.filter(channel => channel.sourceMessageName === 'HAMMER_SERVO_SETPOINT'
  && ['time_boot_ms', 'count', 'angle_0', 'angle_1', 'angle_2'].includes(channel.sourceFieldKey))];
const messages = buildMessageOptions(channels, {});
const message = (name: string) => messages.find(message => message.messageName === name || message.sourceMessageName === name)!;
const samples: ChannelSampleMap = Object.fromEntries(channels.map(channel => [channel.channelKey,
  ChannelSampleBuffer.from(Array.from({ length: 1001 }, (_, index) => {
    const time = index / 20, target = channel.sourceMessageName === 'POSITION_TARGET_LOCAL_NED' || channel.sourceMessageName === 'ATTITUDE_TARGET';
    const phase = time / 50 * Math.PI * 2 + (target ? .3 : 0);
    const roll = .2 * Math.sin(phase) + (target ? .15 : 0), pitch = target ? -.12 : 0, yaw = phase;
    const cr = Math.cos(roll / 2), sr = Math.sin(roll / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2), cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    const fields: Record<string, number> = {
      x: 1.2 * Math.cos(phase), y: 1.2 * Math.sin(phase), z: -.4 * Math.sin(phase * 2) - (target ? .15 : 0),
      roll, pitch, yaw, q_0: cr * cp * cy + sr * sp * sy, q_1: sr * cp * cy - cr * sp * sy,
      q_2: cr * sp * cy + sr * cp * sy, q_3: cr * cp * sy - sr * sp * cy,
      type_mask: channel.sourceMessageName === 'POSITION_TARGET_LOCAL_NED' ? time >= 20 && time < 22 ? 1 : 0 : time >= 24 && time < 25 ? 128 : 0,
      coordinate_frame: time >= 28 && time < 29 ? 7 : 1, time_boot_ms: index * 50,
      count: 3, angle_0: .6 * Math.sin(phase), angle_1: .5 * Math.cos(phase), angle_2: -.25 * Math.sin(phase * .5),
    };
    return { sessionId: 'desired-preview', channelKey: channel.channelKey, timestampMs: startedAt + time * 1000, value: fields[channel.sourceFieldKey] ?? 0 };
  }).filter(sample => !(channel.sourceMessageName === 'POSITION_TARGET_LOCAL_NED' && channel.sourceFieldKey === 'x'
    && (sample.timestampMs - startedAt) / 1000 >= 20 && (sample.timestampMs - startedAt) / 1000 < 22))),
]));
const desired = {
  position: { ...inferPosition(message('POSITION_TARGET_LOCAL_NED')), ...desiredMetadata(message('POSITION_TARGET_LOCAL_NED'), 'position') },
  attitude: { ...inferAttitude(message('ATTITUDE_TARGET')), ...desiredMetadata(message('ATTITUDE_TARGET'), 'attitude') },
};
const actuation = { ...defaultActuationConfig(), model: 'actuator' as const,
  servos: inferServoCommand(message('HAMMER_SERVO_SETPOINT')),
  geometry: { geometry: geometryFromParameters(actuatorParameters()), label: 'Captured airframe', capturedAt: '', metadataHash: null } };
let configs: PlotChartConfig[] = ['trajectory', 'attitude'].map(id => ({ ...defaultConfig(!live), id, title: id === 'trajectory' ? 'Position tracking' : 'Attitude tracking', height: 470, dimension: '3d',
  spatial: { ...defaultSpatialConfig(false), timeSeconds: 8, position: id === 'trajectory' ? inferPosition(message('LOCAL_POSITION_NED')) : null,
    attitude: inferAttitude(message('ATTITUDE')), desired: { ...desired, position: id === 'trajectory' ? desired.position : null }, actuation } }));
export function Preview() {
  const [charts, setCharts] = useState(configs);
  return <main className="min-h-screen bg-slate-950 p-4 text-slate-200">
    <header className="mb-4 flex gap-4 text-sm"><strong className="text-emerald-400">UAV GCS</strong>Plot · Actual and desired pose</header>
    <div id="charts" className="grid grid-cols-2 gap-4">{charts.map(config => <div key={config.id} className="min-w-0 overflow-hidden rounded-lg border border-slate-700">
      <Plot3DChart sessionId="desired-preview" config={config} messageOptions={messages} sampleMap={samples} sessionStartedAtMs={startedAt}
        timelineMode={live ? 'runtime-relative' : 'source-relative'} clearEpoch={0} onRemove={() => {}}
        onConfigChange={next => setCharts(current => { configs = current.map(chart => chart.id === next.id ? next : chart); return configs; })} />
    </div>)}</div>
  </main>;
}
const scenes = new WeakMap<HTMLCanvasElement, Scene>(), draw = SceneSurface.prototype.draw;
SceneSurface.prototype.draw = function (...args) { scenes.set(args[2].canvas, args[0]); draw.apply(this, args); };
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
const chart = (id: string) => document.querySelector<HTMLElement>(`[data-plot-chart-id="${id}"]`)!;
const scene = (id: string) => scenes.get(chart(id).querySelector('canvas')!)!;
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLInputElement ? 'input' : 'change', { bubbles: true }));
}
async function seek(time: number) { for (const id of ['trajectory', 'attitude']) change(chart(id).querySelector<HTMLInputElement>('[aria-label="3D playback time"]')!, String(time)); await settle(); }
function rotorLayout(id: string, model: 'plot-airframe' | 'desired-airframe') {
  return JSON.stringify(scene(id).getObjectByName(model)!.getObjectByName('actuator-model')!.children
    .filter(child => child.userData.owner?.kind === 'motor').map(motor => [motor.position.toArray(), motor.quaternion.toArray()]));
}
function digest(id: string) {
  const canvas = chart(id).querySelector('canvas')!, pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
  let amber = 0, sum = 0;
  for (let i = 0; i < pixels.length; i += 4) { const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    if (r > 120 && g > 60 && r > g * 1.1 && g > b * 1.5) amber++;
    sum = (sum + r * 7 + g * 13 + b * 3) % 1000000007;
  }
  return { amber, sum };
}
async function run() {
  const result: Record<string, unknown> = {};
  try {
    for (let i = 0; i < 180 && !chart('attitude'); i++) await frame();
    await settle();
    assert(!document.querySelector('[role="alert"]'), 'A renderer failed');
    assert(scene('trajectory').getObjectByName('desired-airframe')?.visible, 'Desired model is hidden');
    assert(digest('attitude').amber > 100, 'Desired model has no visible amber geometry');
    const before = digest('trajectory').sum;
    const actualRotors = rotorLayout('trajectory', 'plot-airframe'), desiredRotors = rotorLayout('trajectory', 'desired-airframe');
    await seek(12); assert(digest('trajectory').sum !== before, 'Scrubbing did not update target geometry');
    assert(rotorLayout('trajectory', 'plot-airframe') !== actualRotors, 'Servo targets no longer move the measured model');
    assert(rotorLayout('trajectory', 'desired-airframe') === desiredRotors, 'Servo targets moved the desired rotor planes');
    result.neutralDesiredJoints = true;
    await seek(21); assert(!scene('trajectory').getObjectByName('desired-airframe')?.visible && !scene('trajectory').getObjectByName('desired-position')?.visible, 'Ignored position axes stayed visible');
    await seek(24.5); assert(scene('trajectory').getObjectByName('desired-position')?.visible && !scene('trajectory').getObjectByName('desired-airframe')?.visible, 'Ignored attitude did not leave a position marker');
    await seek(28.5); assert(!scene('trajectory').getObjectByName('desired-airframe')?.visible, 'Relative-frame setpoint was treated as absolute NED');
    await seek(8); result.scrubAndValidity = true;
    chart('trajectory').querySelector<HTMLButtonElement>('[aria-label="Chart settings"]')!.click(); await settle();
    const dialog = document.querySelector('[role="dialog"]')!, details = dialog.querySelector('details')!;
    details.open = true; await settle();
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Desired position"]')!, ''); await settle();
    const actual = scene('trajectory').getObjectByName('plot-airframe')!, target = scene('trajectory').getObjectByName('desired-airframe')!;
    assert(actual.position.distanceTo(target.position) < 1e-9, 'Attitude-only target did not follow actual position');
    change(dialog.querySelector<HTMLSelectElement>('[aria-label="Desired position"]')!, 'POSITION_TARGET_LOCAL_NED'); await settle();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
    result.independentReferences = true;
    if (live) {
      chart('trajectory').querySelector<HTMLButtonElement>('button[aria-pressed]')!.click();
      for (let i = 0; i < 40; i++) await frame();
      assert(!scene('trajectory').getObjectByName('desired-airframe')?.visible, 'Stopped live target stream did not expire');
      result.liveExpiry = true;
    }
    await seek(8);
    chart('trajectory').querySelector<HTMLButtonElement>('[aria-label="Play 3D playback"]')!.click();
    for (let i = 0; i < 12; i++) await frame();
    chart('trajectory').querySelector<HTMLButtonElement>('[aria-label="Pause 3D playback"]')!.click();
    assert(Number(chart('trajectory').querySelector<HTMLInputElement>('[aria-label="3D playback time"]')!.value) > 8, 'Playback did not advance');
    result.playback = true;
    for (const theme of ['light', 'dark'] as const) { applyTheme(theme); await settle(); assert(digest('attitude').amber > 100, 'Theme hid desired pose'); }
    const grid = document.getElementById('charts')!; grid.style.gridTemplateColumns = '1fr'; grid.style.maxWidth = '620px'; await settle();
    assert(chart('trajectory').scrollWidth <= Math.ceil(chart('trajectory').getBoundingClientRect().width), 'Narrow layout overflows');
    grid.style.gridTemplateColumns = ''; grid.style.maxWidth = ''; await seek(8);
    applyTheme(options.get('theme') === 'light' ? 'light' : 'dark'); await settle();
    result.themesAndResize = true; result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (value: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { runBenchmark: run });
