import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowHelper, Quaternion, Scene, Vector3 } from 'three';
import '@src/index.css';
import Plot3DChart from '@src/components/session/plot3d/Plot3DChart';
import { SceneSurface } from '@src/components/session/scene/SceneSurface';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';
import { defaultActuationConfig, inferVectorCommand } from '@src/components/session/plot3d/actuation/config';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { ChannelSampleBuffer, type ChannelSampleMap } from '@src/data/ChannelSampleBuffer';
import type { PlotChartConfig } from '@src/models/plot';
import type { Vector3Tuple } from '@src/models/spatialPlot';
import { applyTheme } from '@src/services/theme';
import { useAppPreferencesStore } from '@src/store/useAppPreferencesStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { spatialTelemetryChannels } from '../../fixtures/spatialTelemetry';
import { hammerTelemetryChannels } from '../../fixtures/hammerTelemetry.generated';

const start = Date.now(), options = new URLSearchParams(location.search);
applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
useAppPreferencesStore.getState().updatePreferences({ plot3DWorldFrame: 'enu', plot3DBodyFrame: 'flu', plot3DRotationDirection: 'world-to-body' });
useSessionStore.getState().addSession({ id: 'coordinate-preview', name: 'Live MAVLink', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
useSessionStore.getState().setSessionStatusLocally('coordinate-preview', 'connected');
const scenes = new WeakMap<HTMLCanvasElement, Scene>(), draw = SceneSurface.prototype.draw;
SceneSurface.prototype.draw = function (...args) { scenes.set(args[2].canvas, args[0]); draw.apply(this, args); };
const cases = [
  { angles: [0, 0, 0], forward: [0, 1, 0], left: [-1, 0, 0], up: [0, 0, 1] },
  { angles: [Math.PI / 2, 0, 0], forward: [0, 1, 0], left: [0, 0, 1], up: [1, 0, 0] },
  { angles: [-Math.PI / 2, 0, 0], forward: [0, 1, 0], left: [0, 0, -1], up: [-1, 0, 0] },
  { angles: [0, Math.PI / 2, 0], forward: [0, 0, 1], left: [-1, 0, 0], up: [0, -1, 0] },
  { angles: [0, -Math.PI / 2, 0], forward: [0, 0, -1], left: [-1, 0, 0], up: [0, 1, 0] },
  { angles: [0, 0, Math.PI / 2], forward: [1, 0, 0], left: [0, 1, 0], up: [0, 0, 1] },
  { angles: [0, 0, -Math.PI / 2], forward: [-1, 0, 0], left: [0, -1, 0], up: [0, 0, 1] },
];
const channels = [...spatialTelemetryChannels, ...hammerTelemetryChannels.filter(channel => channel.sourceMessageName === 'HAMMER_THRUST_TORQUE_SETPOINT')];
const messages = buildMessageOptions(channels, {});
const samples: ChannelSampleMap = Object.fromEntries(channels.map(channel => [channel.channelKey, ChannelSampleBuffer.from(cases.map((pose, index) => {
  const [roll, pitch, yaw] = pose.angles.map(angle => angle / 2);
  const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const fields: Record<string, number> = { roll: pose.angles[0], pitch: pose.angles[1], yaw: pose.angles[2],
    q1: cr * cp * cy + sr * sp * sy, q2: sr * cp * cy - cr * sp * sy,
    q3: cr * sp * cy + sr * cp * sy, q4: cr * cp * sy - sr * sp * cy,
    x: 10 + index * .01, y: 20 + index * .02, z: -30 - index * .03,
    thrust_0: 0, thrust_1: 0, thrust_2: -.6, torque_0: 0, torque_1: 0, torque_2: .3,
    time_boot_ms: index * 1000 };
  return { sessionId: 'coordinate-preview', channelKey: channel.channelKey, timestampMs: start + index * 1000,
    value: fields[channel.sourceFieldKey ?? ''] ?? 0 };
}))]));
const targets = messages.find(message => message.sourceMessageName === 'HAMMER_THRUST_TORQUE_SETPOINT')!;
let configs: PlotChartConfig[] = ['euler', 'quaternion'].map(id => ({ ...defaultConfig(false), id, title: id === 'euler' ? 'ATTITUDE' : 'ATTITUDE_QUATERNION', dimension: '3d', height: 460,
  spatial: { ...defaultSpatialConfig(true), actuation: { ...defaultActuationConfig(), model: 'actuator',
    thrust: inferVectorCommand(targets, 'thrust'), torque: inferVectorCommand(targets, 'torque'),
    geometry: { label: 'Reference geometry', capturedAt: '', metadataHash: null, geometry: { servoCount: 0,
      motors: [[.2, -.2], [.2, .2], [-.2, -.2], [-.2, .2]].map(([x, y], index) => ({ index, position: [x, y, 0], direction: [0, 0, 1], km: index % 2 ? -.03 : .03, joints: [] })) } },
  } } }));
export function Preview() {
  const [charts, setCharts] = useState(configs);
  return <main className="min-h-screen bg-slate-950 p-4 text-slate-200">
    <header className="mb-4 text-sm"><strong className="mr-4 text-emerald-400">UAV GCS</strong>Live MAVLink · coordinate verification</header>
    <div id="charts" className="grid grid-cols-2 gap-4">{charts.map(config => <div key={config.id} className="min-w-0 overflow-hidden rounded-lg border border-slate-700">
      <Plot3DChart sessionId="coordinate-preview" config={config} messageOptions={messages} sampleMap={samples}
        sessionStartedAtMs={start} timelineMode="runtime-relative" clearEpoch={0} onRemove={() => {}}
        onConfigChange={next => setCharts(current => { configs = current.map(chart => chart.id === next.id ? next : chart); return configs; })} />
    </div>)}</div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
const chart = (id: string) => document.querySelector<HTMLElement>(`[data-plot-chart-id="${id}"]`)!;
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const close = (actual: number[], expected: number[]) => expected.every((value, index) => Math.abs(actual[index] - value) < 1e-7);
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLInputElement ? 'input' : 'change', { bubbles: true }));
}
async function run() {
  const result: Record<string, unknown> = {};
  try {
    for (let i = 0; i < 120 && !chart('quaternion'); i++) await frame();
    await settle();
    for (const id of ['euler', 'quaternion']) {
      chart(id).querySelector<HTMLButtonElement>('[aria-label="Chart settings"]')!.click(); await settle();
      const dialog = document.querySelector('[role="dialog"]')!;
      change(dialog.querySelector<HTMLSelectElement>('[aria-label="Position"]')!, 'LOCAL_POSITION_NED'); await settle();
      change(dialog.querySelector<HTMLSelectElement>('[aria-label="Attitude"]')!, id === 'euler' ? 'ATTITUDE' : 'ATTITUDE_QUATERNION'); await settle();
      const saved = configs.find(config => config.id === id)!.spatial!;
      assert(saved.attitude?.frame === 'ned' && saved.attitude.bodyFrame === 'frd' && saved.attitude.direction === 'body-to-world', 'Preferences overrode the MAVLink contract');
      assert(saved.position?.frame === 'ned', 'Position was not NED');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle();
    }
    result.nativeBinding = true;
    for (const [index, pose] of cases.entries()) {
      for (const id of ['euler', 'quaternion']) change(chart(id).querySelector<HTMLInputElement>('[aria-label="3D playback time"]')!, String(index));
      await settle();
      for (const id of ['euler', 'quaternion']) {
        const canvas = chart(id).querySelector('canvas')!, scene = scenes.get(canvas)!;
        scene.updateMatrixWorld(true);
        const model = scene.getObjectByName('actuator-model')!, root = scene.getObjectByName('plot-airframe')!;
        assert(close(root.position.toArray(), [.02 * index, .01 * index, .03 * index]), `${id}: position swap/sign failed at ${index}`);
        for (const [axis, expected] of [[[1, 0, 0], pose.forward], [[0, 1, 0], pose.left], [[0, 0, 1], pose.up]] as [Vector3Tuple, number[]][]) {
          const actual = new Vector3(...axis).applyQuaternion(model.getWorldQuaternion(new Quaternion())).toArray();
          assert(close(actual, expected), `${id}: model basis failed at ${index}: ${actual}`);
        }
        const thrust = scene.getObjectByName('thrust-command') as ArrowHelper;
        assert(thrust.visible && close(new Vector3(0, 1, 0).applyQuaternion(thrust.getWorldQuaternion(new Quaternion())).toArray(), pose.up), `${id}: thrust disagrees with model at ${index}`);
      }
    }
    result.knownPoses = cases.length; result.eulerQuaternionAgreement = true; result.positionAndThrust = true;
    for (const theme of ['light', 'dark'] as const) { applyTheme(theme); await settle(); }
    const grid = document.getElementById('charts')!;
    grid.style.gridTemplateColumns = '1fr'; grid.style.maxWidth = '620px'; await settle();
    assert(chart('euler').scrollWidth <= Math.ceil(chart('euler').getBoundingClientRect().width), 'Coordinate labels overflow');
    grid.style.gridTemplateColumns = ''; grid.style.maxWidth = '';
    for (const id of ['euler', 'quaternion']) change(chart(id).querySelector<HTMLInputElement>('[aria-label="3D playback time"]')!, '0');
    applyTheme(options.get('theme') === 'light' ? 'light' : 'dark'); await settle();
    assert(!document.querySelector('[role="alert"]'), 'Renderer reported an error');
    const canvas = chart('euler').querySelector('canvas')!, pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4) if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) - Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 90) colored++;
    assert(colored > 100, 'The WebGL model is blank');
    result.themesAndResize = true; result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (value: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { runBenchmark: run });
