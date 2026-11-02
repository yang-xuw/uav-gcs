import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ArrowHelper, Box3, Mesh, PerspectiveCamera, Quaternion, Scene, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { SpatialScene } from '@src/components/session/plot3d/SpatialScene';
import { ActuationObjects } from '@src/components/session/plot3d/actuation/ActuationObjects';
import { FrameTrack } from '@src/components/session/plot3d/frames';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';
import type { SpatialPlotConfig } from '@src/models/spatialPlot';
import { DesiredDataBuilder } from '@src/components/session/plot3d/desired/data';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { defaultActuationConfig } from '@src/components/session/plot3d/actuation/config';
import { ActuationDataBuilder } from '@src/components/session/plot3d/actuation/data';
import type { ActuatorGeometry } from '@src/models/actuatorGeometry';

const surface = vi.hoisted(() => ({ draw: vi.fn(), release: vi.fn() }));
vi.mock('@src/components/session/scene/SceneSurface', () => ({ SceneSurface: { acquire: () => ({ surface, release: surface.release }) } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillText: vi.fn() } as unknown as CanvasRenderingContext2D);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function createView() {
  const parent = document.createElement('div'), canvas = document.createElement('canvas');
  parent.append(canvas); document.body.append(parent);
  Object.defineProperties(canvas, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });
  canvas.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => {} });
  const callbacks = { error: vi.fn(), camera: vi.fn() };
  const view = new SpatialScene(canvas, callbacks);
  const rendered = () => {
    const [scene, camera] = surface.draw.mock.lastCall as [Scene, PerspectiveCamera];
    const bodyMarker = scene.getObjectByName('plot-airframe')!;
    const model = scene.getObjectByName('actuator-model')!;
    const marker = scene.children.find(child => child instanceof Mesh && child.geometry instanceof SphereGeometry) as Mesh<SphereGeometry>;
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const size = new Box3().setFromObject(model).getSize(new Vector3());
    const left = new Vector3(-0.1, 0, 0).applyMatrix4(bodyMarker.matrixWorld).project(camera);
    const right = new Vector3(0.1, 0, 0).applyMatrix4(bodyMarker.matrixWorld).project(camera);
    const edge = new Vector3(0, marker.geometry.parameters.radius * marker.scale.y, 0).applyQuaternion(camera.quaternion);
    const markerTop = marker.position.clone().add(edge).project(camera);
    const markerBottom = marker.position.clone().sub(edge).project(camera);
    const markerPixels = Math.abs(markerTop.y - markerBottom.y) * canvas.getBoundingClientRect().height / 2;
    return { scene, camera, bodyMarker, marker, markerPixels, size, projectedSpan: left.distanceTo(right) };
  };
  return { view, canvas, callbacks, rendered, dispose: () => { view.dispose(); parent.remove(); } };
}

function config(unit?: 'm' | 'cm' | 'mm'): SpatialPlotConfig {
  return { ...defaultSpatialConfig(false),
    position: unit ? { messageName: 'position', x: 'x', y: 'y', z: 'z', unit, frame: 'enu' } : null,
    attitude: { messageName: 'attitude', kind: 'euler', roll: 'r', pitch: 'p', yaw: 'h', unit: 'rad', frame: 'enu', bodyFrame: 'frd', direction: 'body-to-world' },
    camera: { position: [1.5, -2, 1.5], target: [0, 0, 0] },
  };
}
function data(distance = 0) {
  const attitude = new FrameTrack(3), position = new FrameTrack(3);
  attitude.append(0, [0, 0, 0]); position.append(0, [0, 0, 0]); position.append(1, [distance, 0, 0]);
  return { position, attitude, range: { min: 0, max: 1 }, revision: 'test' };
}

it('keeps desired rotor planes at neutral while servo targets animate the measured model', async () => {
  const { view, rendered, dispose } = createView();
  try {
    const geometry: ActuatorGeometry = { servoCount: 1, motors: [{ index: 0, position: [.3, 0, 0], direction: [0, 0, 1], km: .03,
      joints: [{ servo: 1, ratio: 1, axis: [0, 1, 0], origin: [0, 0, 0] }] }] };
    const actuation = { ...defaultActuationConfig(), model: 'actuator' as const,
      geometry: { geometry, label: 'Tilt rotor', metadataHash: null, capturedAt: '' },
      servos: { enabled: true, messageName: 'servos', fields: ['s1'], clock: '', count: '', unit: 'rad' as const } };
    const desired: NonNullable<SpatialPlotConfig['desired']> = {
      position: null,
      attitude: { messageName: 'desired', kind: 'euler', roll: 'dr', pitch: 'dp', yaw: 'dy',
        frame: 'enu', bodyFrame: 'flu', direction: 'body-to-world', unit: 'rad' },
    };
    const series = new Map(Object.entries({ s1: [0, Math.PI / 2, -Math.PI / 4], dr: [0, 0, 0], dp: [0, 0, 0], dy: [0, .5, 1] })
      .map(([key, values]) => [key, { identity: values, length: values.length, at: (index: number) => ({ time: index, value: values[index] }) }]));
    const frames = data(); frames.attitude.append(2, [0, 0, 0]);
    view.setData({ ...config(), actuation, desired }, { ...frames,
      actuation: new ActuationDataBuilder().update(actuation, series), desired: new DesiredDataBuilder(desired).update(series) });
    const directions: number[][] = [];
    for (const time of [0, 1, 2, 0]) {
      view.setTime(time, false); await vi.advanceTimersByTimeAsync(32);
      const { scene, bodyMarker } = rendered();
      const ghost = scene.getObjectByName('desired-airframe')!;
      const rotor = (root: typeof ghost) => root.getObjectByName('actuator-model')!.children.find(child => child.userData.owner?.kind === 'motor')!;
      expect(ghost.visible).toBe(true);
      expect(rotor(ghost).position.toArray()).toEqual([.3, 0, 0]);
      expect(rotor(ghost).quaternion.toArray()).toEqual([0, 0, 0, 1]);
      expect(new Vector3(1, 0, 0).applyQuaternion(ghost.quaternion).x).toBeCloseTo(Math.cos(time * .5));
      directions.push(new Vector3(0, 0, 1).applyQuaternion(rotor(bodyMarker).quaternion).toArray());
    }
    expect(directions[0]).toEqual([0, 0, 1]);
    expect(directions[1][0]).toBeCloseTo(1); expect(directions[1][2]).toBeCloseTo(0);
    expect(directions[2][0]).toBeCloseTo(-Math.SQRT1_2);
    expect(directions[3]).toEqual(directions[0]);
  } finally { dispose(); }
});

it('draws and fits the desired path and ghost model without moving the measured pose', async () => {
  const { view, rendered, dispose } = createView();
  try {
    const desired: NonNullable<SpatialPlotConfig['desired']> = {
      position: { messageName: 'sp', x: 'sx', y: 'sy', z: 'sz', frame: 'enu', unit: 'm' },
      attitude: { messageName: 'attsp', kind: 'euler', roll: 'sr', pitch: 'sp', yaw: 'sh', frame: 'enu', bodyFrame: 'flu', direction: 'body-to-world', unit: 'deg' },
    };
    const values = { sx: [10, 11, 12], sy: [0, 0, 0], sz: [1, 1, 1], sr: [0, 0, 0], sp: [0, 0, 0], sh: [0, 90, 180] };
    const targets = new DesiredDataBuilder(desired).update(new Map(Object.entries(values).map(([key, values]) => [key,
      { identity: values, length: values.length, at: (index: number) => ({ time: index, value: values[index] }) }])));
    const frames = data(2); frames.attitude.append(2, [0, 0, 0]);
    const spatial = { ...config('m'), camera: null, desired };
    view.setData(spatial, { ...frames, desired: targets }); view.setTime(.5, false); await vi.advanceTimersByTimeAsync(32);
    const { scene, bodyMarker, camera } = rendered();
    expect(bodyMarker.visible).toBe(true); expect(bodyMarker.position.x).toBeCloseTo(1);
    const ghost = scene.getObjectByName('desired-airframe')!;
    expect(ghost.visible).toBe(true); expect(ghost.position.toArray()).toEqual([10, 0, 1]);
    const ghostSize = new Box3().setFromObject(ghost.getObjectByName('actuator-model')!).getSize(new Vector3());
    expect(Math.max(ghostSize.x, ghostSize.y)).toBeCloseTo(.2);
    const paths = scene.getObjectByName('desired-trajectory')!.children as LineSegments2[];
    expect(paths[0].material.dashed).toBe(true); expect(paths[0].geometry.instanceCount).toBe(2);
    expect(paths[1].geometry.instanceCount).toBe(0);
    expect(camera.position.length()).toBeGreaterThan(10);
    view.setTime(1, false); await vi.advanceTimersByTimeAsync(32);
    expect(paths[1].geometry.instanceCount).toBe(1); expect(ghost.position.toArray()).toEqual([11, 0, 1]);
    const forward = new Vector3(1, 0, 0).applyQuaternion(ghost.quaternion);
    expect(forward.x).toBeCloseTo(0); expect(forward.y).toBeCloseTo(1);
    view.setData({ ...spatial, desired: { ...desired, position: null } }, { ...frames, desired: { ...targets, position: null } });
    view.setTime(.5, false); await vi.advanceTimersByTimeAsync(32);
    expect(ghost.position.x).toBeCloseTo(1); // Attitude-only target follows the measured position.
    view.setData({ ...spatial, desired: { ...desired, attitude: null } }, { ...frames, desired: { ...targets, attitude: null } });
    view.setTime(.5, false); await vi.advanceTimersByTimeAsync(32);
    expect(ghost.visible).toBe(false); expect(scene.getObjectByName('desired-position')!.visible).toBe(true);
    view.setTime(.5, true, 10); await vi.advanceTimersByTimeAsync(32);
    expect(scene.getObjectByName('desired-position')!.visible).toBe(false);
  } finally { dispose(); }
});

it('places FLU rotor geometry and FRD command arrows in the same NED-derived world pose', async () => {
  const { view, rendered, dispose } = createView();
  try {
    const position = new FrameTrack(3), attitude = new FrameTrack(3);
    position.append(0, [10, 20, -30]); position.append(1, [11, 22, -33]);
    attitude.append(0, [0, 0, 0]); attitude.append(1, [0, 0, Math.PI / 2]);
    const actuation = { ...defaultActuationConfig(), model: 'actuator' as const,
      geometry: { label: 'Single rotor', capturedAt: '', metadataHash: null, geometry: { servoCount: 0,
        motors: [{ index: 0, position: [.2, .1, 0] as [number, number, number], direction: [0, 0, 1] as [number, number, number], km: .03, joints: [] }] } },
      thrust: { enabled: true, messageName: 'thrust', fields: ['tx', 'ty', 'tz'] as [string, string, string], clock: '', bodyFrame: 'frd' as const, scale: 1 },
      torque: { enabled: true, messageName: 'torque', fields: ['rx', 'ry', 'rz'] as [string, string, string], clock: '', bodyFrame: 'frd' as const, scale: 1 },
    };
    const values = { tx: 0, ty: 0, tz: -.6, rx: 0, ry: 0, rz: 1 };
    const commands = new ActuationDataBuilder().update(actuation, new Map(Object.entries(values).map(([key, value]) => [key,
      { identity: {}, length: 2, at: (index: number) => ({ time: index, value }) }])));
    const spatial = { ...config('m'), position: { ...config('m').position!, frame: 'ned' as const },
      attitude: { ...config().attitude!, frame: 'ned' as const }, actuation };
    view.setData(spatial, { position, attitude, actuation: commands, revision: 'known-pose', range: { min: 0, max: 1 } });
    view.setTime(1, true); await vi.advanceTimersByTimeAsync(32);
    const { scene, bodyMarker } = rendered();
    const near = (actual: number[], expected: number[]) => expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, 8));
    near(bodyMarker.position.toArray(), [2, 1, 3]);
    const motor = scene.getObjectByName('actuator-model')!.children.find(child => child.userData.owner?.kind === 'motor')!;
    near(motor.getWorldPosition(new Vector3()).toArray(), [2.2, 1.1, 3]);
    near(new Vector3(0, 0, 1).applyQuaternion(motor.getWorldQuaternion(new Quaternion())).toArray(), [0, 0, 1]);
    for (const [name, expected] of [['thrust-command', [0, 0, 1]], ['torque-command', [0, 0, -1]]] as const) {
      const arrow = scene.getObjectByName(name) as ArrowHelper;
      expect(arrow.visible).toBe(true);
      near(new Vector3(0, 1, 0).applyQuaternion(arrow.getWorldQuaternion(new Quaternion())).toArray(), [...expected]);
    }
    view.setData({ ...spatial, position: null, attitude: null }, { position: null, attitude: null, actuation: commands, revision: 'body', range: { min: 0, max: 1 } });
    view.setTime(1, true); await vi.advanceTimersByTimeAsync(32);
    near(rendered().bodyMarker.quaternion.toArray(), [0, 0, 0, 1]);
    near(motor.getWorldPosition(new Vector3()).toArray(), [.2, .1, 0]);
  } finally { dispose(); }
});

it('builds a 20 cm schematic quadrotor with a nose marker, in metre coordinates', () => {
  const objects = new ActuationObjects();
  const model = objects.root.getObjectByName('actuator-model')!;
  objects.root.updateMatrixWorld(true);
  const size = new Box3().setFromObject(model).getSize(new Vector3());
  expect(Math.max(size.x, size.y)).toBeCloseTo(0.2, 7);
  expect(Math.min(size.x, size.y)).toBeGreaterThan(.199);
  expect(size.z).toBeLessThan(0.1);
  expect(model.scale.toArray()).toEqual([1, 1, 1]);
  objects.dispose();
});

it('keeps a captured model visible before telemetry starts and returns to an explicit neutral preview when pose disappears', async () => {
  const { view, rendered, dispose } = createView();
  const geometry: ActuatorGeometry = { servoCount: 1, motors: [{ index: 0, position: [.3, 0, 0], direction: [0, 0, 1], km: .03,
    joints: [{ servo: 1, axis: [0, 0, 1], origin: [0, 0, 0], ratio: 1 }] }] };
  const spatial: SpatialPlotConfig = { ...config('m'), actuation: { ...defaultActuationConfig(), model: 'actuator',
    geometry: { geometry, label: 'Device model', metadataHash: null, capturedAt: '' },
    servos: { enabled: true, messageName: 'servos', fields: ['s1'], clock: '', count: '', unit: 'rad' } } };
  try {
    view.setData(spatial, null); view.setTime(0, true); await vi.advanceTimersByTimeAsync(32);
    expect(rendered().bodyMarker.visible).toBe(true);
    expect(rendered().bodyMarker.position.toArray()).toEqual([0, 0, 0]);
    expect(rendered().bodyMarker.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    const motor = rendered().scene.getObjectByName('actuator-model')!.children.find(child => child.userData.owner?.kind === 'motor')!;
    expect(motor.visible).toBe(true);
    expect(motor.position.toArray()).toEqual([.3, 0, 0]);

    const frames = data(4);
    frames.attitude.append(1, [0, 0, Math.PI / 2]);
    view.setData(spatial, frames); view.setTime(1, true); await vi.advanceTimersByTimeAsync(32);
    expect(rendered().bodyMarker.visible).toBe(true);
    expect(rendered().bodyMarker.position.toArray()).toEqual([4, 0, 0]);
    expect(rendered().bodyMarker.quaternion.toArray()).not.toEqual([0, 0, 0, 1]);
    expect(motor.visible).toBe(true);

    view.setData(spatial, null); await vi.advanceTimersByTimeAsync(32);
    expect(rendered().bodyMarker.visible).toBe(true);
    expect(rendered().bodyMarker.position.toArray()).toEqual([0, 0, 0]);
    expect(rendered().bodyMarker.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    expect(motor.visible).toBe(true);
  } finally { dispose(); }
});

it.each([undefined, 'm', 'cm', 'mm'] as const)('keeps real dimensions while zooming in attitude/position mode with %s units', async unit => {
  const { view, canvas, callbacks, rendered, dispose } = createView();
  try {
    const scale = unit === 'cm' ? 100 : unit === 'mm' ? 1000 : 1;
    const frames = data(4 * scale);
    view.setData(config(unit), unit ? frames : { ...frames, position: null }); view.setTime(0, false);
    await vi.advanceTimersByTimeAsync(32);
    const before = rendered();
    expect(Math.max(before.size.x, before.size.y)).toBeCloseTo(0.2, 7);
    expect(Math.min(before.size.x, before.size.y)).toBeGreaterThan(.199);
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(32);
    const after = rendered();
    expect(after.projectedSpan).toBeGreaterThan(before.projectedSpan * 1.01);
    expect(Math.max(after.size.x, after.size.y)).toBeCloseTo(0.2, 7);
    expect(Math.min(after.size.x, after.size.y)).toBeGreaterThan(.199);
    expect(after.bodyMarker.scale.toArray()).toEqual([1, 1, 1]);
    expect(callbacks.error).not.toHaveBeenCalledWith(expect.any(String));
  } finally { dispose(); }
});

it('fits a useful initial attitude view and keeps large grid extents bounded in memory', async () => {
  const { view, rendered, dispose } = createView();
  try {
    view.setData({ ...config(), camera: null }, { ...data(), position: null });
    view.setTime(0, false); await vi.advanceTimersByTimeAsync(32);
    expect(rendered().camera.position.length()).toBeLessThan(1);
    for (const distance of [4, 40, 10000, 1e9]) {
      view.setData(config('m'), data(distance)); await vi.advanceTimersByTimeAsync(32);
      let grid: Mesh | undefined;
      rendered().scene.traverse(object => { if (object instanceof Mesh && object.material instanceof ShaderMaterial) grid = object; });
      expect(grid!.geometry.getAttribute('position').count).toBe(4);
      expect(new Box3().setFromObject(grid!).getSize(new Vector3()).x).toBeGreaterThanOrEqual(distance);
    }
  } finally { dispose(); }
});

it.each([false, true])('keeps the position dot at 10 screen pixels through zoom/resize (missing attitude: %s)', async missingAttitude => {
  const { view, canvas, rendered, dispose } = createView();
  try {
    view.setData({ ...config('m'), attitude: missingAttitude ? config().attitude : null }, { ...data(4), attitude: null });
    view.setTime(0, false); await vi.advanceTimersByTimeAsync(32);
    const before = rendered();
    expect(before.marker.visible).toBe(true); expect(before.bodyMarker.visible).toBe(false);
    expect(before.markerPixels).toBeCloseTo(10, 6);
    const originalScale = before.marker.scale.x;
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -800, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
    await vi.advanceTimersByTimeAsync(32);
    expect(rendered().markerPixels).toBeCloseTo(10, 6);
    expect(rendered().marker.scale.x).toBeLessThan(originalScale);
    vi.stubGlobal('devicePixelRatio', 2);
    canvas.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON: () => {} });
    view.resize(); await vi.advanceTimersByTimeAsync(32);
    expect(rendered().markerPixels).toBeCloseTo(10, 6);
  } finally { dispose(); }
});
