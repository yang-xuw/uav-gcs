import { OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { actuatorCode, type ActuatorConfiguration, type ActuatorSelection } from '../../../../../models/mavlink/hammer/actuators';
import type { ActuatorGeometry } from '../../../../../models/actuatorGeometry';
import type { ActuatorLayout } from '../../../../../services/actuatorGeometry';
import { activeMotorJoints } from '../../../../../services/mavlink/hammer/actuators/configuration';
import { THEME_CHANGE_EVENT } from '../../../../../services/theme';
import { SceneSurface } from '../../../scene/SceneSurface';
import { ActuatorModel, actuatorModelBounds, actuatorThemeColor } from '../../../scene/ActuatorModel';

interface Callbacks { select: (owner: ActuatorSelection) => void; error: (message: string | null) => void }
interface ClickStart { pointerId: number; x: number; y: number; dragged: boolean }
const defaultPosition = new Vector3(-2.5, -3, 2.2);

export class ActuatorScene {
  private scene = new Scene();
  private camera = new OrthographicCamera(-1, 1, 1, -1, .001, 100);
  private controls: OrbitControls;
  private surface: ReturnType<typeof SceneSurface.acquire>;
  private context: CanvasRenderingContext2D;
  private resize: ResizeObserver;
  private model: ActuatorModel;
  private config: ActuatorConfiguration | null = null;
  private geometry: ActuatorGeometry | null = null;
  private layout: ActuatorLayout | null = null;
  private selection: ActuatorSelection | null = null;
  private motorValues: Record<number, number> | undefined;
  private center = new Vector3();
  private scale = 1;
  private signature = '';
  private frame: number | null = null;
  private disposed = false;
  private down: ClickStart | null = null;
  private ray = new Raycaster();
  private canvas: HTMLCanvasElement;
  private callbacks: Callbacks;

  constructor(canvas: HTMLCanvasElement, labels: HTMLDivElement, callbacks: Callbacks) {
    this.canvas = canvas; this.callbacks = callbacks;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The 3D configuration view is unavailable.');
    this.context = context;
    this.surface = SceneSurface.acquire(error => { this.callbacks.error(error); this.schedule(); });
    this.model = new ActuatorModel(labels, callbacks.select); this.scene.add(this.model.root);
    // OrbitControls caches the camera's up axis during construction.
    this.camera.up.set(0, 0, 1); this.camera.position.copy(defaultPosition);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false; this.controls.rotateSpeed = .7;
    this.controls.minPolarAngle = .01; this.controls.maxPolarAngle = Math.PI - .01;
    this.controls.minZoom = .1; this.controls.maxZoom = 30;
    this.controls.addEventListener('change', this.schedule);
    this.resize = new ResizeObserver(this.schedule); this.resize.observe(canvas);
    canvas.addEventListener('pointerdown', this.pointerDown);
    window.addEventListener('pointermove', this.pointerMove); window.addEventListener('pointerup', this.pointerUp);
    window.addEventListener('pointercancel', this.cancelClick); window.addEventListener('blur', this.cancelClick);
    window.addEventListener(THEME_CHANGE_EVENT, this.theme);
    this.theme();
  }

  private theme = () => {
    this.scene.background = actuatorThemeColor('slate-950');
    this.model.refreshTheme(); this.schedule();
  };

  update(config: ActuatorConfiguration, layout: ActuatorLayout, selection: ActuatorSelection | null, motorValues?: Record<number, number>) {
    this.config = config; this.layout = layout; this.selection = selection;
    this.motorValues = motorValues;
    this.geometry = { motors: config.motors, servoCount: config.servos.length };
    const signature = JSON.stringify(config.motors.map(motor => [motor.position, activeMotorJoints(motor)]));
    if (signature !== this.signature) { this.signature = signature; this.fit(); }
    else { this.updateModel(); this.schedule(); }
  }

  private updateModel() {
    if (!this.geometry || !this.layout || !this.config) return;
    const config = this.config;
    this.model.root.position.copy(this.center).multiplyScalar(-this.scale);
    this.model.root.scale.setScalar(this.scale);
    this.model.update(this.geometry, this.layout, {
      markerScale: 1 / this.scale, selection: this.selection,
      motorTargets: this.motorValues && new Map(config.motors.map(motor => [motor.index, (this.motorValues?.[motor.index] ?? 0) * .35 / this.scale])),
      title: owner => `${actuatorCode(owner)} · OUT${owner.kind === 'motor' ? config.motors[owner.index]?.port : config.servos[owner.index]?.port}`,
    });
  }

  fit = (resetView = false) => {
    if (this.geometry && this.layout) {
      const bounds = actuatorModelBounds(this.geometry, this.layout);
      bounds.getCenter(this.center);
      this.scale = 1 / Math.max(.1, bounds.getSize(new Vector3()).length());
      this.updateModel();
    }
    const offset = resetView ? defaultPosition : this.camera.position.clone().sub(this.controls.target);
    this.camera.zoom = 1; this.controls.target.set(0, 0, 0); this.camera.position.copy(offset);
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
    const hit = this.model.pick(this.ray);
    if (hit) this.callbacks.select(hit);
  };
  private schedule = () => { if (!this.disposed && this.frame === null) this.frame = requestAnimationFrame(this.render); };
  private render = () => {
    this.frame = null; if (this.disposed) return;
    const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
    if (width < 1 || height < 1) return;
    const ratio = Math.min(devicePixelRatio || 1, 2), pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) { this.canvas.width = pixelWidth; this.canvas.height = pixelHeight; }
    this.camera.left = -.78 * width / height; this.camera.right = .78 * width / height;
    this.camera.top = .78; this.camera.bottom = -.78; this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true); this.scene.updateMatrixWorld(true);
    this.surface.surface.draw(this.scene, this.camera, this.context, pixelWidth, pixelHeight);
    this.model.projectLabels(this.camera, width, height);
  };
  dispose() {
    this.disposed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.resize.disconnect(); this.controls.dispose(); this.model.dispose(); this.surface.release();
    this.canvas.removeEventListener('pointerdown', this.pointerDown);
    window.removeEventListener('pointermove', this.pointerMove); window.removeEventListener('pointerup', this.pointerUp);
    window.removeEventListener('pointercancel', this.cancelClick); window.removeEventListener('blur', this.cancelClick);
    window.removeEventListener(THEME_CHANGE_EVENT, this.theme);
  }
}
