import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Group, Mesh, OrthographicCamera, Raycaster, RingGeometry, Scene, ShapeGeometry, Vector2, Vector3 } from 'three';
import { ActuatorScene } from '@src/components/session/mavlink/hammer/actuators/ActuatorScene';
import { actuatorConfiguration } from '@src/services/mavlink/hammer/actuators/configuration';
import { resolveActuatorLayout } from '@src/services/mavlink/hammer/actuators/kinematics';
import { actuatorValues } from '../../../../../fixtures/actuators';

const surface = vi.hoisted(() => ({ draw: vi.fn(), release: vi.fn() }));
const rotationMesh = (motor: Group) => motor.children.find(child => child instanceof Mesh && child.geometry instanceof ShapeGeometry) as Mesh<ShapeGeometry>;
vi.mock('@src/components/session/scene/SceneSurface', () => ({ SceneSurface: { acquire: () => ({ surface, release: surface.release }) } }));

beforeEach(() => {
  vi.useFakeTimers();
  surface.draw.mockClear(); surface.release.mockClear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  for (const name of ['slate-950', 'slate-900', 'slate-700', 'slate-600', 'slate-500', 'emerald-950', 'emerald-400', 'red-400', 'cyan-400', 'amber-400']) {
    document.documentElement.style.setProperty(`--color-${name}`, '100 150 200');
  }
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); document.documentElement.removeAttribute('style'); });

async function setup() {
  const parent = document.createElement('div'), canvas = document.createElement('canvas'), labels = document.createElement('div');
  parent.append(canvas, labels); document.body.append(parent);
  Object.defineProperties(canvas, { clientWidth: { value: 600 }, clientHeight: { value: 400 } });
  canvas.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, toJSON: () => {} });
  canvas.setPointerCapture = vi.fn(); canvas.releasePointerCapture = vi.fn();
  const callbacks = { select: vi.fn(), error: vi.fn() }, view = new ActuatorScene(canvas, labels, callbacks);
  const config = actuatorConfiguration(actuatorValues());
  const update = () => view.update(config, resolveActuatorLayout(config, {}), null);
  update(); await vi.advanceTimersByTimeAsync(32);
  const [scene, camera] = surface.draw.mock.lastCall as [Scene, OrthographicCamera];
  const motors = () => scene.getObjectByName('actuator-model')!.children.filter(child => child.userData.owner?.kind === 'motor') as Group[];
  const project = (point: Vector3) => { const p = point.clone().project(camera); return [(p.x + 1) * 300, (1 - p.y) * 200] as const; };
  const pointer = (type: string, x: number, y: number, button = 0) => canvas.dispatchEvent(new PointerEvent(type, {
    clientX: x, clientY: y, button, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true,
  }));
  const click = (x: number, y: number, button = 0) => { pointer('pointerdown', x, y, button); pointer('pointerup', x, y, button); };
  return { view, config, update, scene, camera, canvas, labels, motors, project, pointer, click, callbacks, dispose: () => { view.dispose(); parent.remove(); } };
}

it('starts behind and to the right with FLU Z up, and horizontal dragging orbits about Z', async () => {
  const v = await setup();
  try {
    expect(v.camera.position.x).toBeLessThan(0); expect(v.camera.position.y).toBeLessThan(0); expect(v.camera.position.z).toBeGreaterThan(0);
    expect(v.camera.up.toArray()).toEqual([0, 0, 1]);
    const before = v.camera.position.clone();
    v.pointer('pointerdown', 300, 200); v.pointer('pointermove', 400, 200); v.pointer('pointerup', 400, 200);
    await vi.advanceTimersByTimeAsync(32);
    expect(v.camera.position.z).toBeCloseTo(before.z, 8);
    expect(v.camera.position.distanceTo(before)).toBeGreaterThan(.5);
    expect(v.camera.position.length()).toBeCloseTo(before.length(), 8);
    expect(v.callbacks.select).not.toHaveBeenCalled();
  } finally { v.dispose(); }
});

it('selects rotor surfaces but does not select decorative lines or empty space at any zoom', async () => {
  const v = await setup();
  try {
    for (const deltaY of [0, -900, 1800]) {
      if (deltaY) v.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(32);
      const ray = new Raycaster();
      let emptyClicks = 0;
      for (let x = 15; x < 600; x += 45) for (let y = 15; y < 400; y += 45) {
        ray.setFromCamera(new Vector2(x / 300 - 1, 1 - y / 200), v.camera);
        // Exclude even decorative meshes here: every remaining pixel is definitely blank.
        const meshes: Mesh[] = [];
        v.scene.traverseVisible(object => { if (object instanceof Mesh) meshes.push(object); });
        if (ray.intersectObjects(meshes, false).length) continue;
        v.click(x, y); emptyClicks++;
      }
      expect(emptyClicks).toBeGreaterThan(25);
      expect(v.callbacks.select).not.toHaveBeenCalled();
    }
    v.view.fit(true); v.update(); await vi.advanceTimersByTimeAsync(32);
    for (const motor of v.motors()) {
      v.click(...v.project(motor.getWorldPosition(new Vector3())));
      expect(v.callbacks.select).toHaveBeenLastCalledWith(motor.userData.owner);
    }
  } finally { v.dispose(); }
});

it('does not select after a drag returns to its start, on right-click, or after cancellation', async () => {
  const v = await setup();
  try {
    const [x, y] = v.project(v.motors()[0].getWorldPosition(new Vector3()));
    v.pointer('pointerdown', x, y); v.pointer('pointermove', x + 35, y); v.pointer('pointermove', x, y); v.pointer('pointerup', x, y);
    v.click(x, y, 2);
    v.pointer('pointerdown', x, y); v.pointer('pointercancel', x, y); v.pointer('pointerup', x, y);
    expect(v.callbacks.select).not.toHaveBeenCalled();
  } finally { v.dispose(); }
});

it('draws distinct CW/CCW arrows about the thrust axis and labels the three body axes', async () => {
  const v = await setup();
  try {
    expect([...v.labels.querySelectorAll('.actuator-axis-label')].map(label => label.textContent)).toEqual(['X', 'Y', 'Z']);
    expect(rotationMesh(v.motors()[0]).scale.y).toBe(-1); // Positive km: clockwise from +thrust.
    expect(rotationMesh(v.motors()[1]).scale.y).toBe(1);
    expect(v.labels.querySelectorAll('[data-spin="cw"]')).toHaveLength(2);
    expect(v.labels.querySelectorAll('[data-spin="ccw"]')).toHaveLength(2);
    v.config.motors[0].direction = [1, 0, 0]; v.config.motors[0].km = 0; v.update();
    expect(rotationMesh(v.motors()[0]).visible).toBe(false);
    expect(new Vector3(0, 0, 1).applyQuaternion(v.motors()[0].quaternion).x).toBeCloseTo(1, 8);
  } finally { v.dispose(); }
});

it('centers the arrowhead on the rim and keeps its direction and plane correct on tilted motors', async () => {
  const v = await setup();
  try {
    const normal = new Vector3(1, 2, 3).normalize();
    for (const motor of v.config.motors) motor.direction = [normal.x, normal.y, normal.z];
    v.update(); v.scene.updateMatrixWorld(true);
    for (const motor of v.motors()) {
      const arrow = rotationMesh(motor);
      const rim = motor.children.find(child => child instanceof Mesh && child.geometry instanceof RingGeometry) as Mesh<RingGeometry>;
      const centerRadius = (rim.geometry.parameters.innerRadius + rim.geometry.parameters.outerRadius) / 2;
      const attribute = arrow.geometry.getAttribute('position');
      const points = Array.from({ length: attribute.count }, (_, index) => new Vector3().fromBufferAttribute(attribute, index));
      const sorted = [...points].sort((a, b) => a.length() - b.length());
      const inner = sorted[0], outer = sorted.at(-1)!;
      expect((inner.length() + outer.length()) / 2).toBeCloseTo(centerRadius, 7);
      expect(inner.clone().normalize().distanceTo(outer.clone().normalize())).toBeLessThan(1e-6);
      const tip = points.find(point => Math.abs(point.y) < 1e-7 && point.x > 0)!;
      expect(tip.length()).toBeCloseTo(centerRadius, 7);
      const center = motor.getWorldPosition(new Vector3());
      for (const point of points) expect(Math.abs(arrow.localToWorld(point.clone()).sub(center).dot(normal))).toBeLessThan(1e-7);
      const shoulder = arrow.localToWorld(inner.clone().add(outer).multiplyScalar(.5)).sub(center);
      const worldTip = arrow.localToWorld(tip.clone()).sub(center);
      const turn = shoulder.clone().cross(worldTip).dot(normal);
      expect(Math.sign(turn)).toBe(v.config.motors[motor.userData.owner.index].km > 0 ? -1 : 1);
    }
  } finally { v.dispose(); }
});

it('preserves an adjusted viewing direction through geometry edits and releases listeners on disposal', async () => {
  const v = await setup();
  v.pointer('pointerdown', 250, 200); v.pointer('pointermove', 300, 240); v.pointer('pointerup', 300, 240);
  const direction = v.camera.position.clone().normalize();
  v.config.motors[0].position = [.3, -.2, .1]; v.update();
  expect(v.camera.position.clone().normalize().distanceTo(direction)).toBeLessThan(1e-8);
  v.dispose();
  expect(v.labels.children).toHaveLength(0);
  expect(surface.release).toHaveBeenCalledOnce();
  v.click(300, 200);
  expect(v.callbacks.select).not.toHaveBeenCalled();
});

it('shows distinct per-motor joints driven by one servo, without inventing positions for unused servos', async () => {
  const v = await setup();
  try {
    v.config.motors = v.config.motors.slice(0, 2);
    v.config.motors[0].joints = [{ servo: 1, ratio: 1, axis: [0, 0, 1], origin: [.2, -.2, .1] }];
    v.config.motors[1].joints = [{ servo: 1, ratio: 2, axis: [0, 1, 0], origin: [-.2, .2, -.1] }];
    v.update(); await vi.advanceTimersByTimeAsync(32);
    const joints = v.scene.getObjectByName('actuator-model')!.children.filter(child => child.visible && child.userData.owner?.kind === 'servo');
    expect(joints).toHaveLength(2);
    expect(joints.every(joint => joint.userData.owner.index === 0)).toBe(true);
    expect(joints[0].position.distanceTo(joints[1].position)).toBeGreaterThan(.2);
    for (const joint of joints) {
      v.click(...v.project(joint.getWorldPosition(new Vector3())));
      expect(v.callbacks.select).toHaveBeenLastCalledWith({ kind: 'servo', index: 0 });
    }
    expect(v.labels.querySelectorAll('.actuator-label:not([hidden])')).toHaveLength(4);
  } finally { v.dispose(); }
});

it('ignores inactive joint origins when framing the layout', async () => {
  const v = await setup();
  try {
    const before = v.motors().map(motor => motor.getWorldPosition(new Vector3()).toArray());
    for (const motor of v.config.motors) for (const joint of motor.joints.slice(2)) joint.origin = [1e10, -1e10, 1e10];
    v.update(); v.view.fit(true); v.update(); await vi.advanceTimersByTimeAsync(32);
    expect(v.motors().map(motor => motor.getWorldPosition(new Vector3()).toArray())).toEqual(before);
  } finally { v.dispose(); }
});
