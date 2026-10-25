import { ArrowHelper, BufferGeometry, CircleGeometry, Color, DoubleSide, Float32BufferAttribute, Group, Line, LineBasicMaterial,
  Mesh, MeshBasicMaterial, OrthographicCamera, Quaternion, Raycaster, RingGeometry, Scene, Shape, ShapeGeometry, SphereGeometry, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { actuatorCode, sameActuator, type ActuatorConfiguration, type ActuatorSelection, type Vec3 } from '../../../../../models/mavlink/hammer/actuators';
import { normalized, type ActuatorLayout } from '../../../../../services/mavlink/hammer/actuators/kinematics';
import { activeMotorJoints } from '../../../../../services/mavlink/hammer/actuators/configuration';
import { THEME_CHANGE_EVENT } from '../../../../../services/theme';
import { SceneSurface } from '../../../scene/SceneSurface';
import { disposeSceneObject } from '../../../plot3d/sceneObjects';

interface Callbacks { select: (owner: ActuatorSelection) => void; error: (message: string | null) => void }
interface MarkerTarget { key: string; owner: ActuatorSelection; joint?: { motor: number; slot: number } }
interface Marker extends MarkerTarget {
  root: Group; label: HTMLButtonElement;
  ring: MeshBasicMaterial; fill: MeshBasicMaterial; pickable: Mesh[];
  rim?: Mesh; spin?: Mesh; spinMaterial?: MeshBasicMaterial;
}
interface AxisLabel { element: HTMLSpanElement; tip: Vector3 }
interface ClickStart { pointerId: number; x: number; y: number; dragged: boolean }
const zAxis = new Vector3(0, 0, 1);
const defaultPosition = new Vector3(-2.5, -3, 2.2);
const rotorRadius = .085;
const rotorRimWidth = .005;
const color = (name: string) => new Color(`rgb(${getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim().split(/\s+/).join(',')})`);
const jointPositionKey = (servo: number, origin: Vec3) => `${servo}:${origin.map(value => value.toPrecision(9)).join(':')}`;

function rotationArrow(material: MeshBasicMaterial): Mesh<ShapeGeometry> {
  const centerRadius = rotorRadius - rotorRimWidth / 2;
  const innerRadius = rotorRadius - rotorRimWidth;
  const start = .48, shoulder = Math.PI * 2 - .32;
  const headHalfWidth = rotorRimWidth * 1.8;
  const x = Math.cos(shoulder), y = Math.sin(shoulder);
  const shape = new Shape();
  shape.moveTo(Math.cos(start) * rotorRadius, Math.sin(start) * rotorRadius);
  shape.absarc(0, 0, rotorRadius, start, shoulder, false);
  // Both shoulders straddle the same centerline; the tip lands on that circle.
  shape.lineTo(x * (centerRadius + headHalfWidth), y * (centerRadius + headHalfWidth));
  shape.lineTo(centerRadius, 0);
  shape.lineTo(x * (centerRadius - headHalfWidth), y * (centerRadius - headHalfWidth));
  shape.lineTo(x * innerRadius, y * innerRadius);
  shape.absarc(0, 0, innerRadius, shoulder, start, true);
  shape.closePath();
  return new Mesh(new ShapeGeometry(shape, 64), material);
}

export class ActuatorScene {
  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, .001, 100);
  private controls: OrbitControls;
  private surface: ReturnType<typeof SceneSurface.acquire>;
  private context: CanvasRenderingContext2D;
  private resize: ResizeObserver;
  private markers: Marker[] = [];
  private arms: Line[] = [];
  private axes = new Group();
  private reference = new Group();
  private axisLabels: AxisLabel[] = [];
  private config: ActuatorConfiguration | null = null;
  private layout: ActuatorLayout | null = null;
  private selection: ActuatorSelection | null = null;
  private center = new Vector3();
  private scale = 1;
  private signature = '';
  private frame: number | null = null;
  private disposed = false;
  private down: ClickStart | null = null;
  private ray = new Raycaster();
  private canvas: HTMLCanvasElement;
  private labels: HTMLDivElement;
  private callbacks: Callbacks;

  constructor(canvas: HTMLCanvasElement, labels: HTMLDivElement, callbacks: Callbacks) {
    this.canvas = canvas; this.labels = labels; this.callbacks = callbacks;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The 3D configuration view is unavailable.');
    this.context = context;
    this.surface = SceneSurface.acquire(error => { this.callbacks.error(error); this.schedule(); });
    // OrbitControls caches the camera's up axis during construction.
    this.camera.up.copy(zAxis);
    this.camera.position.copy(defaultPosition);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.rotateSpeed = .7;
    this.controls.minPolarAngle = .01;
    this.controls.maxPolarAngle = Math.PI - .01;
    this.controls.minZoom = .1;
    this.controls.maxZoom = 30;
    this.controls.addEventListener('change', this.schedule);
    this.scene.add(this.axes, this.reference);
    this.resize = new ResizeObserver(this.schedule); this.resize.observe(canvas);
    canvas.addEventListener('pointerdown', this.pointerDown);
    window.addEventListener('pointermove', this.pointerMove);
    window.addEventListener('pointerup', this.pointerUp);
    window.addEventListener('pointercancel', this.cancelClick);
    window.addEventListener('blur', this.cancelClick);
    window.addEventListener(THEME_CHANGE_EVENT, this.theme);
    this.theme();
  }
  private theme = () => {
    this.scene.background = color('slate-950');
    disposeSceneObject(this.reference); this.reference.clear();
    this.axisLabels.forEach(label => label.element.remove()); this.axisLabels = [];
    const origin = new Vector3(), directions = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), zAxis];
    directions.forEach((direction, index) => {
      const axisColor = color(['red-400', 'emerald-400', 'cyan-400'][index]);
      this.reference.add(new ArrowHelper(direction, origin, .24, axisColor, .025, .012));
      const element = document.createElement('span');
      element.className = 'actuator-axis-label';
      element.textContent = ['X', 'Y', 'Z'][index];
      element.setAttribute('aria-label', `${element.textContent} axis · ${['forward', 'left', 'up'][index]}`);
      element.style.color = `#${axisColor.getHexString()}`;
      this.labels.append(element);
      this.axisLabels.push({ element, tip: direction.clone().multiplyScalar(.285) });
    });
    if (this.config && this.layout) this.update(this.config, this.layout, this.selection);
    this.schedule();
  };
  private marker(target: MarkerTarget): Marker {
    const { owner } = target;
    const root = new Group(), ring = new MeshBasicMaterial({ color: color('slate-500'), side: DoubleSide }), fill = new MeshBasicMaterial({ color: color('slate-900'), side: DoubleSide });
    const pickable: Mesh[] = [];
    let rim: Mesh | undefined, spin: Mesh | undefined, spinMaterial: MeshBasicMaterial | undefined;
    if (owner.kind === 'motor') {
      const disk = new Mesh(new CircleGeometry(rotorRadius, 64), fill);
      rim = new Mesh(new RingGeometry(rotorRadius - rotorRimWidth, rotorRadius, 64), ring);
      root.add(disk, rim);
      const hub = new Mesh(new SphereGeometry(.012, 10, 8), ring); hub.position.z = .005; root.add(hub);
      pickable.push(disk, hub);
      root.add(new ArrowHelper(zAxis, new Vector3(0, 0, .012), .16, color('slate-500'), .028, .018));
      // Keep the rim on the disk plane without z-fighting from either viewing side.
      spinMaterial = new MeshBasicMaterial({ color: color('cyan-400'), side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
      ring.polygonOffset = true; ring.polygonOffsetFactor = -1; ring.polygonOffsetUnits = -1;
      spin = rotationArrow(spinMaterial); root.add(spin);
    } else {
      const hub = new Mesh(new SphereGeometry(.022, 12, 10), ring);
      root.add(hub); pickable.push(hub);
    }
    for (const mesh of pickable) mesh.userData.owner = owner;
    root.userData.owner = owner; root.userData.joint = target.joint; this.scene.add(root);
    const label = document.createElement('button'); label.type = 'button'; label.className = 'actuator-label';
    label.textContent = actuatorCode(owner); label.setAttribute('aria-label', `Select ${owner.kind} ${owner.index + 1}`);
    label.addEventListener('click', () => this.callbacks.select(owner)); this.labels.append(label);
    return { ...target, root, label, ring, fill, pickable, rim, spin, spinMaterial };
  }
  private position(point: Vec3) { return new Vector3(...point).sub(this.center).multiplyScalar(this.scale); }
  update(config: ActuatorConfiguration, layout: ActuatorLayout, selection: ActuatorSelection | null) {
    this.config = config; this.layout = layout; this.selection = selection;
    const signature = JSON.stringify(config.motors.map(motor => [motor.position, activeMotorJoints(motor)]));
    if (signature !== this.signature) { this.signature = signature; this.fit(); }
    const targets: MarkerTarget[] = [
      ...config.motors.map(motor => ({ key: `motor:${motor.index}`, owner: { kind: 'motor' as const, index: motor.index } })),
      ...layout.joints.map(joint => ({ key: `joint:${joint.motor}:${joint.slot}:${joint.servo}`, owner: { kind: 'servo' as const, index: joint.servo }, joint })),
    ];
    if (targets.length !== this.markers.length || targets.some((target, i) => target.key !== this.markers[i]?.key)) {
      for (const marker of this.markers) { this.scene.remove(marker.root); disposeSceneObject(marker.root); marker.label.remove(); }
      this.markers = targets.map(target => this.marker(target));
    }
    const jointsBySlot = new Map(layout.joints.map(joint => [`${joint.motor}:${joint.slot}`, joint]));
    const jointGroups = new Map<string, typeof layout.joints>();
    for (const joint of layout.joints) {
      const key = jointPositionKey(joint.servo, joint.origin), group = jointGroups.get(key) ?? [];
      group.push(joint); jointGroups.set(key, group);
    }
    for (const marker of this.markers) {
      const motor = marker.owner.kind === 'motor' ? layout.motors.find(motor => motor.index === marker.owner.index) : null;
      const servo = marker.owner.kind === 'servo' ? config.servos[marker.owner.index] : null;
      const joint = marker.joint && jointsBySlot.get(`${marker.joint.motor}:${marker.joint.slot}`);
      const group = joint && jointGroups.get(jointPositionKey(joint.servo, joint.origin));
      const point = motor?.position ?? joint?.origin;
      const visible = Boolean(point?.every(Number.isFinite) && (motor || joint && group?.[0] === joint));
      marker.root.visible = visible; marker.label.hidden = !visible;
      if (!visible || !point) continue;
      marker.root.position.copy(this.position(point));
      if (motor) marker.root.quaternion.copy(new Quaternion().setFromUnitVectors(zAxis, new Vector3(...motor.direction).normalize()));
      const selected = sameActuator(selection, marker.owner), controlled = selection?.kind === 'servo' && motor?.servos.includes(selection.index + 1);
      marker.ring.color.copy(color(selected || controlled ? 'emerald-400' : 'slate-500'));
      marker.fill.color.copy(color(selected ? 'emerald-950' : 'slate-900'));
      marker.label.dataset.selected = String(selected); marker.label.dataset.controlled = String(Boolean(controlled));
      marker.label.title = `${actuatorCode(marker.owner)} · OUT${motor ? config.motors[motor.index].port : servo?.port}`;
      if (joint && group) {
        marker.label.textContent = group.length === 1 ? `${actuatorCode(marker.owner)} · M${joint.motor + 1}` : actuatorCode(marker.owner);
        marker.label.title += ` · ${group.map(item => `M${item.motor + 1}, tilt ${item.slot + 1}`).join(' / ')}`;
      }
      if (motor && marker.rim && marker.spin && marker.spinMaterial) {
        const km = config.motors[motor.index].km;
        marker.spin.visible = Number.isFinite(km) && km !== 0;
        marker.rim.visible = !marker.spin.visible;
        // Viewed from +thrust toward the rotor: positive km is clockwise.
        marker.spin.scale.y = km > 0 ? -1 : 1;
        marker.spinMaterial.color.copy(color(km > 0 ? 'cyan-400' : 'amber-400'));
        marker.label.dataset.spin = km === 0 ? 'none' : km > 0 ? 'cw' : 'ccw';
        marker.label.title += km === 0 ? '' : km > 0 ? ' · CW' : ' · CCW';
      }
    }
    while (this.arms.length < layout.motors.length) {
      const line = new Line(new BufferGeometry().setAttribute('position', new Float32BufferAttribute(new Float32Array(6), 3)), new LineBasicMaterial({ color: color('slate-700') }));
      this.arms.push(line); this.scene.add(line);
    }
    this.arms.forEach((line, index) => {
      const motor = layout.motors[index]; line.visible = Boolean(motor);
      if (motor) { const attribute = line.geometry.getAttribute('position'); attribute.setXYZ(0, ...this.position([0, 0, 0]).toArray()); attribute.setXYZ(1, ...this.position(motor.position).toArray()); attribute.needsUpdate = true; line.geometry.computeBoundingSphere(); }
      (line.material as LineBasicMaterial).color.copy(color('slate-700'));
    });
    disposeSceneObject(this.axes); this.axes.clear();
    if (selection) {
      const positions = layout.joints.filter(joint => selection.kind === 'motor' ? joint.motor === selection.index : joint.servo === selection.index);
      const seen = new Set<string>();
      for (const joint of positions) {
        const axis = normalized(joint.axis); if (!axis || !joint.origin.every(Number.isFinite)) continue;
        const signature = [...joint.origin, ...axis].map(value => value.toPrecision(8)).join(':'); if (seen.has(signature)) continue; seen.add(signature);
        const direction = new Vector3(...axis), origin = this.position(joint.origin).addScaledVector(direction, -.2);
        this.axes.add(new ArrowHelper(direction, origin, .4, color('emerald-400'), .03, .016));
      }
    }
    this.reference.position.copy(this.position([0, 0, 0])); this.schedule();
  }
  fit = (resetView = false) => {
    const points = [...(this.config?.motors.flatMap(motor => [motor.position, ...activeMotorJoints(motor).map(joint => joint.origin)]) ?? []),
      ...(this.layout?.motors.map(motor => motor.position) ?? []), ...(this.layout?.joints.map(joint => joint.origin) ?? []), [0, 0, 0] as Vec3].filter(point => point.every(Number.isFinite));
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    points.forEach(point => { min.min(new Vector3(...point)); max.max(new Vector3(...point)); });
    this.center.copy(min).add(max).multiplyScalar(.5);
    this.scale = 1 / Math.max(.1, max.clone().sub(min).length());
    const offset = resetView ? defaultPosition : this.camera.position.clone().sub(this.controls.target);
    this.camera.zoom = 1;
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(offset);
    this.camera.lookAt(this.controls.target); this.controls.update(); this.schedule();
  };
  private cancelClick = () => { this.down = null; };
  private pointerDown = (event: PointerEvent) => {
    if (this.down || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.isPrimary === false) { this.down = null; return; }
    this.down = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
  };
  private pointerMove = (event: PointerEvent) => {
    if (this.down?.pointerId === event.pointerId && Math.hypot(event.clientX - this.down.x, event.clientY - this.down.y) > 4) this.down.dragged = true;
  };
  private pointerUp = (event: PointerEvent) => {
    const down = this.down;
    this.down = null;
    if (!down || down.pointerId !== event.pointerId || down.dragged || event.button !== 0 || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
    const bounds = this.canvas.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1 || event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;
    this.camera.updateMatrixWorld(true); this.scene.updateMatrixWorld(true);
    this.ray.setFromCamera(new Vector2((event.clientX - bounds.left) / bounds.width * 2 - 1, 1 - (event.clientY - bounds.top) / bounds.height * 2), this.camera);
    const targets = this.markers.filter(marker => marker.root.visible).flatMap(marker => marker.pickable);
    const hit = this.ray.intersectObjects(targets, false)[0];
    if (hit) this.callbacks.select(hit.object.userData.owner as ActuatorSelection);
  };
  private schedule = () => { if (!this.disposed && this.frame === null) this.frame = requestAnimationFrame(this.render); };
  private render = () => {
    this.frame = null; if (this.disposed) return;
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight; if (width < 1 || height < 1) return;
    const ratio = Math.min(devicePixelRatio || 1, 2), pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) { this.canvas.width = pixelWidth; this.canvas.height = pixelHeight; }
    this.camera.left = -.78 * width / height; this.camera.right = .78 * width / height; this.camera.top = .78; this.camera.bottom = -.78; this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true); this.scene.updateMatrixWorld(true);
    this.surface.surface.draw(this.scene, this.camera, this.context, pixelWidth, pixelHeight);
    const occupied: Array<[number, number]> = [];
    for (const label of this.axisLabels) {
      const point = this.reference.localToWorld(label.tip.clone()).project(this.camera);
      const x = (point.x + 1) * width / 2, y = (1 - point.y) * height / 2;
      label.element.hidden = point.z < -1 || point.z > 1 || x < 0 || x > width || y < 0 || y > height;
      label.element.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
      if (!label.element.hidden) occupied.push([x, y]);
    }
    for (const marker of this.markers) {
      if (!marker.root.visible) continue;
      const point = marker.root.position.clone().project(this.camera);
      marker.label.hidden = Math.abs(point.x) > 1 || Math.abs(point.y) > 1 || Math.abs(point.z) > 1;
      if (marker.label.hidden) continue;
      let x = Math.max(24, Math.min(width - 24, (point.x + 1) * width / 2));
      let y = Math.max(16, Math.min(height - 16, (1 - point.y) * height / 2 + (marker.owner.kind === 'motor' ? 30 : -22)));
      for (let attempt = 0; attempt < 20 && occupied.some(([a, b]) => Math.abs(a - x) < 36 && Math.abs(b - y) < 23); attempt++) { y += y > height / 2 ? -24 : 24; x += attempt % 2 ? 8 : -8; }
      occupied.push([x, y]); marker.label.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    }
  };
  dispose() {
    this.disposed = true; if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.resize.disconnect(); this.controls.dispose(); this.surface.release();
    this.canvas.removeEventListener('pointerdown', this.pointerDown);
    window.removeEventListener('pointermove', this.pointerMove); window.removeEventListener('pointerup', this.pointerUp);
    window.removeEventListener('pointercancel', this.cancelClick); window.removeEventListener('blur', this.cancelClick);
    window.removeEventListener(THEME_CHANGE_EVENT, this.theme);
    disposeSceneObject(this.scene); this.labels.replaceChildren();
  }
}
