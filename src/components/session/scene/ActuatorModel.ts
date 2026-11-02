import { ArrowHelper, Box3, BufferGeometry, Camera, CircleGeometry, Color, DoubleSide, Float32BufferAttribute, Group,
  Line, LineBasicMaterial, Matrix4, Mesh, MeshBasicMaterial, Quaternion, Raycaster, RingGeometry, SphereGeometry, Vector3 } from 'three';
import type { ActuatorElement, ActuatorGeometry, VehicleModelLine } from '../../../models/actuatorGeometry';
import type { Vector3Tuple } from '../../../models/spatialPlot';
import { normalized, type ActuatorLayout } from '../../../services/actuatorGeometry';
import { disposeSceneObject } from './disposeSceneObject';
import { rotorRotationArrow } from './rotorObjects';
import './ActuatorModel.css';

export const ACTUATOR_ROTOR_RADIUS = .085;
const rimWidth = .005;
const zAxis = new Vector3(0, 0, 1);
const code = (owner: ActuatorElement) => `${owner.kind === 'motor' ? 'M' : 'S'}${owner.index + 1}`;
const sameOwner = (a: ActuatorElement | null | undefined, b: ActuatorElement) => a?.kind === b.kind && a.index === b.index;
const jointPositionKey = (servo: number, origin: Vector3Tuple) => `${servo}:${origin.map(value => value.toPrecision(9)).join(':')}`;
const fallbackColors = {
  'slate-950': '#020617', 'slate-900': '#0f172a', 'slate-700': '#334155', 'slate-500': '#64748b',
  'emerald-950': '#022c22', 'emerald-400': '#34d399', 'red-400': '#f87171', 'cyan-400': '#22d3ee', 'amber-400': '#fbbf24',
};
type Palette = Record<keyof typeof fallbackColors, Color>;

export function actuatorThemeColor(name: keyof Palette): Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
  return new Color(value ? `rgb(${value.split(/\s+/).join(',')})` : fallbackColors[name]);
}

export function actuatorModelBounds(geometry: ActuatorGeometry, layout: ActuatorLayout, bodyLines: VehicleModelLine[] = []): Box3 {
  const points: Vector3Tuple[] = [[0, 0, 0], ...layout.motors.map(motor => motor.position), ...layout.joints.map(joint => joint.origin)];
  for (const motor of geometry.motors) {
    points.push(motor.position);
    for (const joint of motor.joints) { if (joint.servo === 0) break; points.push(joint.origin); }
  }
  points.push(...bodyLines.flatMap(line => line.points));
  return new Box3().setFromPoints(points.filter(point => point.every(Number.isFinite)).map(point => new Vector3(...point)));
}

interface MarkerTarget { key: string; owner: ActuatorElement; joint?: { motor: number; slot: number } }
interface Marker extends MarkerTarget {
  root: Group;
  label: HTMLElement | null;
  ring: MeshBasicMaterial;
  fill: MeshBasicMaterial;
  pickable: Mesh[];
  rim?: Mesh;
  spin?: Mesh;
  spinMaterial?: MeshBasicMaterial;
  direction?: ArrowHelper;
}
export interface ActuatorModelOptions {
  markerScale: number;
  selection?: ActuatorElement | null;
  title?: (owner: ActuatorElement) => string;
  showActuatorLabels?: boolean;
  bodyLines?: VehicleModelLine[];
  /** Metres in model coordinates. Undefined shows nominal directions; an empty map hides target arrows. */
  motorTargets?: ReadonlyMap<number, number>;
}

interface LabelRect { left: number; top: number; right: number; bottom: number }
function placeLabel(x: number, y: number, labelWidth: number, labelHeight: number, occupied: LabelRect[], width: number, height: number): LabelRect | null {
  const halfWidth = labelWidth / 2, halfHeight = labelHeight / 2, gap = 6;
  if (labelWidth + gap * 2 > width || labelHeight + gap * 2 > height) return null;
  const candidates = [[x, y]];
  for (const rect of occupied) {
    const left = rect.left - halfWidth - gap, right = rect.right + halfWidth + gap;
    const top = rect.top - halfHeight - gap, bottom = rect.bottom + halfHeight + gap;
    candidates.push([x, top], [x, bottom], [left, y], [right, y], [left, top], [right, top], [left, bottom], [right, bottom]);
  }
  const positions = candidates.map(([cx, cy]) => ({
    x: Math.max(halfWidth + gap, Math.min(width - halfWidth - gap, cx)),
    y: Math.max(halfHeight + gap, Math.min(height - halfHeight - gap, cy)),
  })).sort((a, b) => (a.x - x) ** 2 + (a.y - y) ** 2 - (b.x - x) ** 2 - (b.y - y) ** 2);
  for (const point of positions) {
    const rect = { left: point.x - halfWidth, right: point.x + halfWidth, top: point.y - halfHeight, bottom: point.y + halfHeight };
    if (occupied.every(other => rect.right + 4 <= other.left || rect.left - 4 >= other.right || rect.bottom + 4 <= other.top || rect.top - 4 >= other.bottom)) return rect;
  }
  return null;
}

/** Shared geometry, appearance, labels and hit surfaces. Camera and playback stay with each view. */
export class ActuatorModel {
  readonly root = new Group();
  private markers: Marker[] = [];
  private arms: Line<BufferGeometry, LineBasicMaterial>[] = [];
  private axes: ArrowHelper[] = [];
  private reference = new Group();
  private artwork = new Group();
  private artworkSource: VehicleModelLine[] | undefined;
  private axisLabels: { element: HTMLSpanElement; tip: Vector3 }[] = [];
  private palette: Palette;
  private state: { geometry: ActuatorGeometry; layout: ActuatorLayout; options: ActuatorModelOptions } | null = null;
  private labels?: HTMLElement;
  private onSelect?: (owner: ActuatorElement) => void;
  private appearance: 'normal' | 'desired';

  constructor(labels?: HTMLElement, onSelect?: (owner: ActuatorElement) => void, appearance: 'normal' | 'desired' = 'normal') {
    this.appearance = appearance;
    this.labels = labels; this.onSelect = onSelect;
    this.root.name = 'actuator-model';
    this.root.add(this.reference, this.artwork);
    this.palette = this.readPalette();
    this.refreshTheme();
  }

  private readPalette(): Palette {
    return Object.fromEntries(Object.keys(fallbackColors).map(name => [name, actuatorThemeColor(name as keyof Palette)])) as Palette;
  }

  refreshTheme() {
    this.palette = this.readPalette();
    disposeSceneObject(this.reference); this.reference.clear();
    this.axisLabels.forEach(label => label.element.remove()); this.axisLabels = [];
    [new Vector3(1, 0, 0), new Vector3(0, 1, 0), zAxis].forEach((direction, index) => {
      const color = this.palette[(['red-400', 'emerald-400', 'cyan-400'] as const)[index]];
      this.reference.add(new ArrowHelper(direction, new Vector3(), .24, color, .025, .012));
      if (this.labels) {
        const element = document.createElement('span'); element.className = 'actuator-axis-label';
        element.hidden = true;
        element.textContent = ['X', 'Y', 'Z'][index];
        element.setAttribute('aria-label', `Body FLU · ${element.textContent} ${['forward', 'left', 'up'][index]}`);
        element.style.color = `#${color.getHexString()}`; this.labels.append(element);
        this.axisLabels.push({ element, tip: direction.clone().multiplyScalar(.285) });
      }
    });
    this.artworkSource = undefined;
    if (this.state) this.update(this.state.geometry, this.state.layout, this.state.options);
  }

  private createMarker(target: MarkerTarget): Marker {
    const { owner } = target;
    const root = new Group();
    const ring = new MeshBasicMaterial({ color: this.palette['slate-500'], side: DoubleSide });
    const fill = new MeshBasicMaterial({ color: this.palette['slate-900'], side: DoubleSide });
    const pickable: Mesh[] = [];
    let rim: Mesh | undefined, spin: Mesh | undefined, spinMaterial: MeshBasicMaterial | undefined, direction: ArrowHelper | undefined;
    if (owner.kind === 'motor') {
      const disk = new Mesh(new CircleGeometry(ACTUATOR_ROTOR_RADIUS, 64), fill);
      rim = new Mesh(new RingGeometry(ACTUATOR_ROTOR_RADIUS - rimWidth, ACTUATOR_ROTOR_RADIUS, 64), ring);
      const hub = new Mesh(new SphereGeometry(.012, 10, 8), ring); hub.position.z = .005;
      direction = new ArrowHelper(zAxis, new Vector3(0, 0, .012), .16, this.palette['slate-500'], .028, .018);
      spinMaterial = new MeshBasicMaterial({ color: this.palette['cyan-400'], side: DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      ring.polygonOffset = true; ring.polygonOffsetFactor = -1; ring.polygonOffsetUnits = -1;
      spin = rotorRotationArrow(spinMaterial, ACTUATOR_ROTOR_RADIUS, rimWidth);
      root.add(disk, rim, hub, direction, spin); pickable.push(disk, hub);
    } else {
      const hub = new Mesh(new SphereGeometry(.022, 12, 10), ring);
      root.add(hub); pickable.push(hub);
    }
    root.userData.owner = owner; root.userData.joint = target.joint;
    for (const mesh of pickable) mesh.userData.owner = owner;
    this.root.add(root);
    let label: HTMLElement | null = null;
    if (this.labels) {
      if (this.onSelect) {
        const button = document.createElement('button'); button.type = 'button';
        button.setAttribute('aria-label', `Select ${owner.kind} ${owner.index + 1}`);
        button.addEventListener('click', () => this.onSelect?.(owner)); label = button;
      } else { label = document.createElement('span'); label.dataset.readonly = 'true'; }
      label.className = 'actuator-label'; label.textContent = code(owner); this.labels.append(label);
      label.hidden = true;
    }
    return { ...target, root, label, ring, fill, pickable, rim, spin, spinMaterial, direction };
  }

  update(geometry: ActuatorGeometry, layout: ActuatorLayout, options: ActuatorModelOptions) {
    this.state = { geometry, layout, options };
    const scale = options.markerScale;
    const targets: MarkerTarget[] = [
      ...geometry.motors.map(motor => ({ key: `motor:${motor.index}`, owner: { kind: 'motor' as const, index: motor.index } })),
      ...geometry.motors.flatMap(motor => {
        const joints: MarkerTarget[] = [];
        for (const [slot, joint] of motor.joints.entries()) {
          if (joint.servo === 0) break;
          if (!Number.isInteger(joint.servo) || joint.servo < 1 || joint.servo > geometry.servoCount) continue;
          joints.push({ key: `joint:${motor.index}:${slot}:${joint.servo}`, owner: { kind: 'servo', index: joint.servo - 1 },
            joint: { motor: motor.index, slot } });
        }
        return joints;
      }),
    ];
    if (targets.length !== this.markers.length || targets.some((target, index) => target.key !== this.markers[index]?.key)) {
      for (const marker of this.markers) { this.root.remove(marker.root); disposeSceneObject(marker.root); marker.label?.remove(); }
      this.markers = targets.map(target => this.createMarker(target));
    }
    const motors = new Map(layout.motors.map(motor => [motor.index, motor]));
    const definitions = new Map(geometry.motors.map(motor => [motor.index, motor]));
    const jointsBySlot = new Map(layout.joints.map(joint => [`${joint.motor}:${joint.slot}`, joint]));
    const jointGroups = new Map<string, typeof layout.joints>();
    for (const joint of layout.joints) {
      const key = jointPositionKey(joint.servo, joint.origin), group = jointGroups.get(key) ?? [];
      group.push(joint); jointGroups.set(key, group);
    }
    for (const marker of this.markers) {
      const motor = marker.owner.kind === 'motor' ? motors.get(marker.owner.index) : undefined;
      const joint = marker.joint && jointsBySlot.get(`${marker.joint.motor}:${marker.joint.slot}`);
      const group = joint && jointGroups.get(jointPositionKey(joint.servo, joint.origin));
      const point = motor?.position ?? joint?.origin;
      marker.root.visible = Boolean(point?.every(Number.isFinite) && (motor || joint && group?.[0] === joint));
      if (!marker.root.visible || !point) { if (marker.label) marker.label.hidden = true; continue; }
      marker.root.position.fromArray(point); marker.root.scale.setScalar(scale);
      if (motor) marker.root.quaternion.copy(new Quaternion().setFromUnitVectors(zAxis, new Vector3(...motor.direction).normalize()));
      const selected = sameOwner(options.selection, marker.owner);
      const controlled = options.selection?.kind === 'servo' && motor?.servos.includes(options.selection.index + 1);
      marker.ring.color.copy(this.palette[selected || controlled ? 'emerald-400' : 'slate-500']);
      marker.fill.color.copy(this.palette[selected ? 'emerald-950' : 'slate-900']);
      let title = options.title?.(marker.owner) ?? code(marker.owner);
      if (joint && group) title += ` · ${group.map(item => `M${item.motor + 1}, tilt ${item.slot + 1}`).join(' / ')}`;
      if (motor && marker.rim && marker.spin && marker.spinMaterial && marker.direction) {
        const km = definitions.get(motor.index)!.km;
        marker.spin.visible = Number.isFinite(km) && km !== 0; marker.rim.visible = !marker.spin.visible;
        marker.spin.scale.y = km > 0 ? -1 : 1;
        marker.spinMaterial.color.copy(this.palette[km > 0 ? 'cyan-400' : 'amber-400']);
        if (marker.label) marker.label.dataset.spin = km === 0 ? 'none' : km > 0 ? 'cw' : 'ccw';
        title += km === 0 ? '' : km > 0 ? ' · CW' : ' · CCW';
        const target = options.motorTargets?.get(motor.index);
        const length = options.motorTargets === undefined ? .16 : (target ?? 0) / scale;
        marker.direction.visible = Number.isFinite(length) && length > 0;
        if (marker.direction.visible) marker.direction.setLength(length, Math.min(length * .25, .028), Math.min(length * .12, .018));
        marker.direction.setColor(this.palette[options.motorTargets === undefined ? 'slate-500' : 'cyan-400']);
      }
      if (marker.label) {
        marker.label.textContent = joint && group?.length === 1 ? `${code(marker.owner)} · M${joint.motor + 1}` : code(marker.owner);
        marker.label.title = title; marker.label.dataset.selected = String(selected); marker.label.dataset.controlled = String(Boolean(controlled));
      }
    }
    while (this.arms.length < layout.motors.length) {
      const line = new Line(new BufferGeometry().setAttribute('position', new Float32BufferAttribute(new Float32Array(6), 3)), new LineBasicMaterial());
      this.arms.push(line); this.root.add(line);
    }
    this.arms.forEach((line, index) => {
      const motor = layout.motors[index]; line.visible = Boolean(motor); line.material.color.copy(this.palette['slate-700']);
      if (!motor) return;
      const position = line.geometry.getAttribute('position'); position.setXYZ(0, 0, 0, 0); position.setXYZ(1, ...motor.position);
      position.needsUpdate = true; line.geometry.computeBoundingSphere(); line.geometry.computeBoundingBox();
    });
    this.updateAxes(layout, options);
    this.reference.scale.setScalar(scale);
    if (options.bodyLines !== this.artworkSource) {
      disposeSceneObject(this.artwork); this.artwork.clear(); this.artworkSource = options.bodyLines;
      for (const line of options.bodyLines ?? []) {
        this.artwork.add(new Line(new BufferGeometry().setFromPoints(line.points.map(point => new Vector3(...point))),
          new LineBasicMaterial({ color: this.palette[line.color === 'accent' ? 'amber-400' : 'slate-500'] })));
      }
    }
    if (this.appearance === 'desired') this.applyDesiredAppearance();
  }

  private applyDesiredAppearance() {
    this.root.traverse(object => {
      if (!(object instanceof Mesh || object instanceof Line)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      for (const material of materials) {
        if (!(material instanceof MeshBasicMaterial || material instanceof LineBasicMaterial)) continue;
        material.color.copy(this.palette['amber-400']);
        material.transparent = true; material.depthWrite = false;
        material.opacity = object instanceof Mesh && object.geometry instanceof CircleGeometry ? .06 : .7;
        if (material.polygonOffset) material.polygonOffsetFactor = -2;
      }
    });
  }

  private updateAxes(layout: ActuatorLayout, options: ActuatorModelOptions) {
    const seen = new Set<string>();
    const joints = layout.joints.filter(joint => {
      if (!options.selection || (options.selection.kind === 'motor' ? joint.motor !== options.selection.index : joint.servo !== options.selection.index)) return false;
      const axis = normalized(joint.axis);
      if (!axis || !joint.origin.every(Number.isFinite)) return false;
      const key = [...joint.origin, ...axis].map(value => value.toPrecision(8)).join(':');
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
    while (this.axes.length < joints.length) {
      const arrow = new ArrowHelper(zAxis, new Vector3(), 1, this.palette['emerald-400']); this.axes.push(arrow); this.root.add(arrow);
    }
    this.axes.forEach((arrow, index) => {
      const joint = joints[index]; arrow.visible = Boolean(joint);
      if (!joint) return;
      const direction = new Vector3(...normalized(joint.axis)!);
      arrow.position.fromArray(joint.origin).addScaledVector(direction, -.2 * options.markerScale);
      arrow.setDirection(direction); arrow.setLength(.4 * options.markerScale, .03 * options.markerScale, .016 * options.markerScale);
      arrow.setColor(this.palette['emerald-400']);
    });
  }

  /** Bounds in FLU model coordinates, independent of the view's parent transforms. */
  bounds(): Box3 {
    const bounds = new Box3();
    const visit = (object: Group | Group['children'][number], parent: Matrix4) => {
      if (!object.visible) return;
      object.updateMatrix();
      const matrix = parent.clone().multiply(object.matrix);
      if (object instanceof Mesh || object instanceof Line) {
        if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
        if (object.geometry.boundingBox) bounds.union(object.geometry.boundingBox.clone().applyMatrix4(matrix));
      }
      for (const child of object.children) visit(child, matrix);
    };
    for (const child of this.root.children) visit(child, new Matrix4());
    return bounds;
  }

  pick(ray: Raycaster): ActuatorElement | null {
    const hit = ray.intersectObjects(this.markers.filter(marker => marker.root.visible).flatMap(marker => marker.pickable), false)[0];
    return hit ? hit.object.userData.owner as ActuatorElement : null;
  }

  private rotorLabelBounds(camera: Camera, width: number, height: number): LabelRect[] {
    const bounds: LabelRect[] = [];
    for (const marker of this.markers) {
      if (!marker.root.visible || marker.owner.kind !== 'motor') continue;
      marker.root.updateWorldMatrix(true, false);
      const rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      // Project the rim itself so the clearance follows camera zoom and rotor tilt.
      for (let index = 0; index < 32; index++) {
        const angle = index * Math.PI / 16;
        const point = new Vector3(Math.cos(angle) * ACTUATOR_ROTOR_RADIUS, Math.sin(angle) * ACTUATOR_ROTOR_RADIUS, 0)
          .applyMatrix4(marker.root.matrixWorld).project(camera);
        if (Math.abs(point.z) > 1) continue;
        const x = (point.x + 1) * width / 2, y = (1 - point.y) * height / 2;
        rect.left = Math.min(rect.left, x); rect.right = Math.max(rect.right, x);
        rect.top = Math.min(rect.top, y); rect.bottom = Math.max(rect.bottom, y);
      }
      if (rect.right >= 0 && rect.left <= width && rect.bottom >= 0 && rect.top <= height) bounds.push(rect);
    }
    return bounds;
  }

  projectLabels(camera: Camera, width: number, height: number) {
    let visible = true;
    for (let parent: Group['parent'] = this.root; parent; parent = parent.parent) visible &&= parent.visible;
    const occupied: LabelRect[] = [];
    for (const label of this.axisLabels) {
      const point = this.reference.localToWorld(label.tip.clone()).project(camera);
      const x = (point.x + 1) * width / 2, y = (1 - point.y) * height / 2;
      label.element.hidden = !visible || point.z < -1 || point.z > 1 || x < 0 || x > width || y < 0 || y > height;
      label.element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      if (!label.element.hidden) {
        const halfWidth = (label.element.offsetWidth || 18) / 2, halfHeight = (label.element.offsetHeight || 18) / 2;
        occupied.push({ left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight });
      }
    }
    if (!visible || this.state?.options.showActuatorLabels === false) {
      this.markers.forEach(marker => { if (marker.label) marker.label.hidden = true; });
      return;
    }
    occupied.push(...this.rotorLabelBounds(camera, width, height));
    const projected: Array<{ element: HTMLElement; x: number; y: number }> = [];
    for (const marker of this.markers) {
      if (!marker.label) continue;
      const point = marker.root.getWorldPosition(new Vector3()).project(camera);
      marker.label.hidden = !marker.root.visible || Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || Math.abs(point.z) > 1;
      if (marker.label.hidden) continue;
      projected.push({ element: marker.label, x: (point.x + 1) * width / 2,
        y: (1 - point.y) * height / 2 + (marker.owner.kind === 'motor' ? 30 : -22) });
    }
    // Measure after revealing labels, before writing any positions.
    const labels = projected.map(label => ({ ...label,
      width: label.element.offsetWidth || (label.element.textContent?.length ?? 3) * 7 + 14,
      height: label.element.offsetHeight || 24,
    }));
    for (const label of labels) {
      const rect = placeLabel(label.x, label.y, label.width, label.height, occupied, width, height);
      label.element.hidden = !rect;
      if (!rect) continue;
      occupied.push(rect);
      label.element.style.transform = `translate(${(rect.left + rect.right) / 2}px, ${(rect.top + rect.bottom) / 2}px) translate(-50%, -50%)`;
    }
  }

  dispose() {
    this.markers.forEach(marker => marker.label?.remove()); this.axisLabels.forEach(label => label.element.remove());
    disposeSceneObject(this.root); this.root.clear(); this.state = null;
  }
}
