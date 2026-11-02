import { afterEach, expect, it } from 'vitest';
import { ArrowHelper, Box3, CircleGeometry, Group, Mesh, MeshBasicMaterial, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three';
import { ActuatorModel, actuatorModelBounds } from '@src/components/session/scene/ActuatorModel';
import { ActuationObjects } from '@src/components/session/plot3d/actuation/ActuationObjects';
import { defaultActuationConfig } from '@src/components/session/plot3d/actuation/config';
import { resolveActuatorGeometry } from '@src/services/actuatorGeometry';
import { resolveDefaultVehicleModel } from '@src/models/vehicleModels/registry';
import type { ActuatorGeometry } from '@src/models/actuatorGeometry';
import type { ActuationFrame } from '@src/components/session/plot3d/actuation/data';

const emptyFrame: ActuationFrame = { thrust: null, torque: null, motors: null, servos: null };
const geometry: ActuatorGeometry = { servoCount: 1, motors: Array.from({ length: 6 }, (_, index) => ({
  index, position: [.3 * Math.cos(index * Math.PI / 3), .3 * Math.sin(index * Math.PI / 3), 0],
  direction: [0, 0, 1], km: index % 2 ? -.03 : .03,
  joints: index === 0 ? [{ servo: 1, axis: [0, 0, 1], origin: [0, 0, 0], ratio: 1 }] : [],
})) };
const markers = (root: Group) => root.getObjectByName('actuator-model')!.children.filter(child => child instanceof Group && child.userData.owner) as Group[];
const models: Array<{ dispose: () => void }> = [];
const host = () => { const div = document.createElement('div'); document.body.append(div); return div; };
afterEach(() => { models.splice(0).forEach(model => model.dispose()); document.body.replaceChildren(); });

it('keeps co-located servo labels outside the projected rotor disk while orbiting and zooming', () => {
  const labels = host(), model = new ActuatorModel(labels, () => {}); models.push(model);
  const overlapping: ActuatorGeometry = { servoCount: 1, motors: [{ index: 0, position: [0, 0, 0], direction: [0, 0, 1], km: .03,
    joints: [{ servo: 1, ratio: 1, axis: [0, 1, 0], origin: [0, 0, 0] }] }] };
  model.update(overlapping, resolveActuatorGeometry(overlapping, { 0: .3 }), { markerScale: 1 });
  const servo = labels.querySelector<HTMLElement>('[aria-label="Select servo 1"]')!;
  Object.defineProperties(servo, { offsetWidth: { value: 72 }, offsetHeight: { value: 24 } });
  const motor = markers(model.root).find(marker => marker.userData.owner.kind === 'motor')!;
  const disk = motor.children.find(child => child instanceof Mesh && child.geometry instanceof CircleGeometry) as Mesh<CircleGeometry>;
  const camera = new OrthographicCamera(-.75, .75, .5, -.5, .001, 100);
  for (const position of [[0, 0, 2], [1, -1, 2]]) for (const zoom of [1, 2.5]) {
    camera.position.fromArray(position); camera.lookAt(0, 0, 0); camera.zoom = zoom;
    camera.updateProjectionMatrix(); camera.updateMatrixWorld(true); model.root.updateMatrixWorld(true);
    model.projectLabels(camera, 600, 400);
    expect(servo.hidden).toBe(false);
    const match = servo.style.transform.match(/translate\(([-\d.e+]+)px, ([-\d.e+]+)px\)/)!;
    const x = Number(match[1]), y = Number(match[2]);
    const vertices = disk.geometry.getAttribute('position');
    const projected = Array.from({ length: vertices.count }, (_, index) => {
      const point = new Vector3().fromBufferAttribute(vertices, index).applyMatrix4(disk.matrixWorld).project(camera);
      return { x: (point.x + 1) * 300, y: (1 - point.y) * 200 };
    });
    const left = Math.min(...projected.map(point => point.x)), right = Math.max(...projected.map(point => point.x));
    const top = Math.min(...projected.map(point => point.y)), bottom = Math.max(...projected.map(point => point.y));
    expect(x + 36 <= left || x - 36 >= right || y + 12 <= top || y - 12 >= bottom).toBe(true);
    expect(x - 36).toBeGreaterThanOrEqual(0); expect(x + 36).toBeLessThanOrEqual(600);
    expect(y - 12).toBeGreaterThanOrEqual(0); expect(y + 12).toBeLessThanOrEqual(400);
  }
});

it('shares rotor and joint appearance while reserving actuator number labels for the editor', () => {
  const editLabels = host(), plotLabels = host();
  const editor = new ActuatorModel(editLabels, () => {}), plot = new ActuationObjects(plotLabels);
  models.push(editor, plot);
  const layout = resolveActuatorGeometry(geometry, {});
  const markerScale = actuatorModelBounds(geometry, layout).getSize(new Vector3()).length();
  editor.update(geometry, layout, { markerScale });
  plot.setGeometry(geometry);
  plot.update({ ...defaultActuationConfig(), model: 'actuator' }, emptyFrame);
  const appearance = (root: Group) => markers(root).map(marker => ({
    owner: marker.userData.owner, position: marker.position.toArray(), scale: marker.scale.toArray(),
    meshes: marker.children.filter(child => child instanceof Mesh).map(mesh => ({
      shape: mesh.geometry.type, vertices: Array.from(mesh.geometry.getAttribute('position').array),
      color: (mesh.material as MeshBasicMaterial).color.getHex(), opacity: (mesh.material as MeshBasicMaterial).opacity,
      scale: mesh.scale.toArray(), visible: mesh.visible,
    })),
  }));
  expect(appearance(plot.root)).toEqual(appearance(editor.root));
  expect(markers(plot.root)).toHaveLength(7);
  expect([...plotLabels.children].map(label => label.textContent)).toEqual([...editLabels.children].map(label => label.textContent));
  expect(plotLabels.querySelector('button')).toBeNull();
  expect(plotLabels.querySelectorAll('[data-readonly="true"]')).toHaveLength(7);
  expect(editLabels.querySelectorAll('button')).toHaveLength(7);
  const camera = new PerspectiveCamera(45, 1.5, .001, 100);
  camera.up.set(0, 0, 1); camera.position.set(1, -2, 2); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  editor.root.updateMatrixWorld(true); plot.root.updateMatrixWorld(true);
  editor.projectLabels(camera, 600, 400); plot.projectLabels(camera, 600, 400);
  expect(editLabels.querySelectorAll('.actuator-label:not([hidden])')).toHaveLength(7);
  expect(plotLabels.querySelectorAll('.actuator-label:not([hidden])')).toHaveLength(0);
  expect(plotLabels.querySelectorAll('.actuator-axis-label:not([hidden])')).toHaveLength(3);
});

it('keeps all geometry visible at neutral joint angles when servo targets are missing and keeps number labels hidden', () => {
  const labels = host(), plot = new ActuationObjects(labels); models.push(plot);
  plot.setGeometry(geometry);
  const config = { ...defaultActuationConfig(), model: 'actuator' as const,
    servos: { enabled: true, messageName: 'servo', fields: ['angle'], clock: '', count: '', unit: 'rad' as const } };
  plot.update(config, { ...emptyFrame, servos: [Math.PI / 2] });
  const motor = markers(plot.root).find(marker => marker.userData.owner.kind === 'motor' && marker.userData.owner.index === 0)!;
  expect(motor.position.x).toBeCloseTo(0, 10); expect(motor.position.y).toBeCloseTo(.3, 10);
  const camera = new PerspectiveCamera(45, 1.5, .001, 100);
  camera.up.set(0, 0, 1); camera.position.set(1, -2, 2); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const project = () => { plot.root.updateMatrixWorld(true); plot.projectLabels(camera, 600, 400); };
  project();
  const label = [...labels.querySelectorAll<HTMLElement>('.actuator-axis-label')].find(label => label.textContent === 'X')!;
  const first = label.style.transform;
  expect(label.hidden).toBe(false);
  plot.root.position.x = .4; plot.root.rotation.z = .2; project();
  expect(label.style.transform).not.toBe(first);
  plot.update(config, emptyFrame); project();
  expect(motor.visible).toBe(true);
  expect(motor.position.x).toBeCloseTo(.3, 10); expect(motor.position.y).toBeCloseTo(0, 10);
  expect(markers(plot.root).filter(marker => marker.visible && marker.userData.owner.kind === 'motor')).toHaveLength(6);
  expect(emptyFrame.servos).toBeNull();
  plot.refreshTheme(); project();
  expect(labels.querySelectorAll('.actuator-label:not([hidden])')).toHaveLength(0);
  plot.update(config, { ...emptyFrame, servos: [Math.PI / 2] }); project();
  expect(motor.position.x).toBeCloseTo(0, 10); expect(motor.position.y).toBeCloseTo(.3, 10);
  expect(labels.querySelectorAll('.actuator-label:not([hidden])')).toHaveLength(0);
  plot.root.visible = false; project();
  expect([...labels.children].every(label => (label as HTMLElement).hidden)).toBe(true);
  plot.dispose(); expect(labels.children).toHaveLength(0); models.pop();
});

it('keeps partial or zero-count target arrays from hiding the model or inventing motor arrow directions', () => {
  const plot = new ActuationObjects(); models.push(plot);
  const twoServos = { ...geometry, servoCount: 2, motors: geometry.motors.map(motor => motor.index === 1
    ? { ...motor, joints: [{ servo: 2, axis: [0, 0, 1] as [number, number, number], origin: [0, 0, 0] as [number, number, number], ratio: 1 }] } : motor) };
  plot.setGeometry(twoServos);
  const config = { ...defaultActuationConfig(), model: 'actuator' as const,
    servos: { enabled: true, messageName: 'servo', fields: ['s1', 's2'], clock: '', count: 'count', unit: 'rad' as const },
    motors: { enabled: true, messageName: 'motor', fields: ['m1', 'm2'], clock: '', count: 'count', unitField: '', unit: 'normalized' as const, scale: 1 } };
  const motors = () => markers(plot.root).filter(marker => marker.userData.owner.kind === 'motor');
  const arrow = (motor: Group) => motor.children.find(child => child instanceof ArrowHelper)!;
  plot.update(config, { ...emptyFrame, servos: [Math.PI / 2], motors: { unit: 'normalized', values: [.5, .5] } });
  expect(motors().every(motor => motor.visible)).toBe(true);
  expect(arrow(motors()[0]).visible).toBe(true);
  expect(arrow(motors()[1]).visible).toBe(false);
  expect(motors()[1].position.toArray()).toEqual(twoServos.motors[1].position);
  plot.update(config, { ...emptyFrame, servos: [], motors: { unit: 'normalized', values: [] } });
  expect(motors()).toHaveLength(6);
  expect(motors().every(motor => motor.visible && !arrow(motor).visible)).toBe(true);
  plot.update(config, { ...emptyFrame, servos: [0, Math.PI / 4], motors: { unit: 'normalized', values: [.5, .5] } });
  expect(arrow(motors()[1]).visible).toBe(true);
});

it('uses the registered fallback for missing IDs without projecting real targets onto decorative rotors', () => {
  const plot = new ActuationObjects(); models.push(plot);
  plot.setGeometry(null, 'not-installed');
  const config = { ...defaultActuationConfig(), defaultModelId: 'not-installed',
    motors: { enabled: true, messageName: 'motors', fields: ['m1'], clock: '', count: '', unitField: '', unit: 'normalized' as const, scale: 10 } };
  const first = markers(plot.root).find(marker => marker.userData.owner.kind === 'motor')!;
  const arrow = first.children.find(child => child instanceof ArrowHelper)!;
  const initialScale = arrow.line.scale.clone();
  plot.update(config, { ...emptyFrame, motors: { unit: 'normalized', values: [1] } });
  expect(arrow.line.scale.toArray()).toEqual(initialScale.toArray());
  plot.root.updateMatrixWorld(true);
  const size = new Box3().setFromObject(plot.root.getObjectByName('actuator-model')!).getSize(new Vector3());
  expect(Math.max(size.x, size.y)).toBeCloseTo(resolveDefaultVehicleModel().referenceSizeMeters, 7);
});
