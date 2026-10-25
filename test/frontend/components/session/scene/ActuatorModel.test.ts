import { afterEach, expect, it } from 'vitest';
import { ArrowHelper, Box3, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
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

it('draws six rotors and their joints with the same materials, spin shapes and labels in editing and playback', () => {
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
});

it('keeps geometry in metres, applies servo targets, projects labels through the body pose and hides stale branches', () => {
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
  const label = [...labels.querySelectorAll<HTMLElement>('.actuator-label')].find(label => label.textContent === 'M1')!;
  const first = label.style.transform;
  expect(label.hidden).toBe(false);
  plot.root.position.x = .4; plot.root.rotation.z = .2; project();
  expect(label.style.transform).not.toBe(first);
  plot.update(config, emptyFrame); project();
  expect(motor.visible).toBe(false); expect(label.hidden).toBe(true);
  expect(markers(plot.root).filter(marker => marker.visible && marker.userData.owner.kind === 'motor')).toHaveLength(5);
  plot.root.visible = false; project();
  expect([...labels.children].every(label => (label as HTMLElement).hidden)).toBe(true);
  plot.dispose(); expect(labels.children).toHaveLength(0); models.pop();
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
