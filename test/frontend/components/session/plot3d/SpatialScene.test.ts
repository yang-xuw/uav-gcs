import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Box3, Mesh, PerspectiveCamera, Scene, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { SpatialScene } from '@src/components/session/plot3d/SpatialScene';
import { ActuationObjects } from '@src/components/session/plot3d/actuation/ActuationObjects';
import { FrameTrack } from '@src/components/session/plot3d/frames';
import { defaultSpatialConfig } from '@src/components/session/plot3d/config';
import type { SpatialPlotConfig } from '@src/models/spatialPlot';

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
