import { AmbientLight, AxesHelper, Box3, Color, DirectionalLight, Group,
  Mesh, MeshBasicMaterial, MeshLambertMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { SpatialCameraState, SpatialPlotConfig, Vector3Tuple } from '../../../models/spatialPlot';
import { THEME_CHANGE_EVENT } from '../../../services/theme';
import type { SpatialData } from './data';
import { positionScale, sampleAttitude, samplePosition } from './pose';
import { positionToScene } from '../../../services/spatialCoordinates';
import { axisLabel, createMeterGrid, disposeSceneObject } from './sceneObjects';
import { SceneSurface } from '../scene/SceneSurface';
import { ActuationObjects } from './actuation/ActuationObjects';
import { sampleActuation } from './actuation/data';
import type { ActuatorGeometry } from '../../../models/actuatorGeometry';
import { resolveDefaultVehicleModel } from '../../../models/vehicleModels/registry';
import { defaultActuationConfig } from './actuation/config';
import { PositionTrail } from './PositionTrail';
import { desiredPosition, sampleDesired } from './desired/data';
import { actuatorThemeColor } from '../scene/ActuatorModel';

interface Callbacks {
  camera: (state: SpatialCameraState | null) => void;
  error: (message: string | null) => void;
}

const POSITION_MARKER_DIAMETER_PX = 10;
const fallbackActuation = defaultActuationConfig();

/** Owns only the view. Raw frames, playback time and persisted bindings live outside Three.js. */
export class SpatialScene {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private scene = new Scene();
  private camera = new PerspectiveCamera(45, 1, 0.001, 10000);
  private controls: OrbitControls;
  private surface: ReturnType<typeof SceneSurface.acquire>;
  private observer: ResizeObserver;
  private callbacks: Callbacks;
  private actuation: ActuationObjects;
  private geometry: ActuatorGeometry | null = null;
  private defaultModelId: string | undefined;
  private modelRadius = resolveDefaultVehicleModel().referenceSizeMeters;
  private marker = new Mesh(new SphereGeometry(0.5, 16, 12), new MeshLambertMaterial());
  private markerCameraPosition = new Vector3();
  private helpers = new Group();
  private path = new PositionTrail('actual-trajectory');
  private desiredPath = new PositionTrail('desired-trajectory', true);
  private desiredModel = new ActuationObjects(undefined, 'desired');
  private desiredMarker = new Mesh(new SphereGeometry(.5, 12, 8), new MeshBasicMaterial({ wireframe: true, transparent: true, opacity: .85 }));
  private origin = new Vector3();
  private bounds = new Box3();
  private data: SpatialData | null = null;
  private config: SpatialPlotConfig | null = null;
  private savedCamera: SpatialCameraState | null = null;
  private manualCamera = false;
  private time = 0;
  private live = false;
  private freshnessTime = 0;
  private frame: number | null = null;
  private disposed = false;
  private radius = this.modelRadius;
  private lastHelperSize = 0;
  private dataError: string | null = null;
  private surfaceError: string | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: Callbacks, labels?: HTMLElement) {
    this.canvas = canvas; this.callbacks = callbacks;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create the 3D display canvas.');
    this.context = context;
    this.actuation = new ActuationObjects(labels);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', this.schedule);
    this.controls.addEventListener('start', this.markManual);
    this.controls.addEventListener('end', this.commitCamera);
    this.scene.add(new AmbientLight(0xffffff, 0.8));
    const light = new DirectionalLight(0xffffff, 1.8); light.position.set(3, -4, 8); this.scene.add(light);
    this.desiredModel.root.name = 'desired-airframe';
    this.desiredMarker.name = 'desired-position';
    this.scene.add(this.marker, this.path.root, this.desiredPath.root, this.helpers, this.actuation.root, this.desiredModel.root, this.desiredMarker);
    try {
      this.surface = SceneSurface.acquire(error => { this.surfaceError = error; callbacks.error(error ?? this.dataError); if (!error) this.schedule(); });
    } catch (error) {
      this.controls.dispose(); this.scene.remove(this.actuation.root, this.desiredModel.root);
      this.actuation.dispose(); this.desiredModel.dispose(); disposeSceneObject(this.scene); throw error;
    }
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas.parentElement ?? canvas);
    window.addEventListener(THEME_CHANGE_EVENT, this.changeTheme);
    this.changeTheme(); this.fit(); this.resize();
  }

  private colors() {
    const root = getComputedStyle(document.documentElement);
    return { line: root.getPropertyValue('--plot-series-1').trim() || '#22d3ee',
      grid: root.getPropertyValue('--plot-grid').trim() || '#1e293b',
      text: root.getPropertyValue('--plot-axis').trim() || '#94a3b8' };
  }

  private changeTheme = (): void => {
    const colors = this.colors();
    const background = getComputedStyle(this.canvas.parentElement ?? this.canvas).backgroundColor;
    this.scene.background = new Color(background === 'rgba(0, 0, 0, 0)' ? '#0f172a' : background);
    this.path.color(colors.line); this.marker.material.color.set(colors.line);
    const desiredColor = actuatorThemeColor('amber-400');
    this.desiredPath.color(`#${desiredColor.getHexString()}`); this.desiredMarker.material.color.copy(desiredColor);
    this.actuation.refreshTheme(); this.desiredModel.refreshTheme();
    this.updateHelpers(true); this.setTime(this.time, this.live, this.freshnessTime);
  };

  setData(config: SpatialPlotConfig, data: SpatialData | null): void {
    try { this.updateData(config, data); this.dataError = null; }
    catch (error) { this.dataError = String(error); }
    this.callbacks.error(this.surfaceError ?? this.dataError);
  }

  private updateData(config: SpatialPlotConfig, data: SpatialData | null): void {
    this.config = config; this.data = data;
    const geometry = config.actuation?.model === 'actuator' ? config.actuation.geometry?.geometry ?? null : null;
    const defaultModelId = config.actuation?.defaultModelId;
    if (geometry !== this.geometry || defaultModelId !== this.defaultModelId) {
      this.geometry = geometry;
      this.defaultModelId = defaultModelId;
      this.actuation.setGeometry(geometry, defaultModelId);
      this.desiredModel.setGeometry(geometry, defaultModelId);
      this.modelRadius = geometry ? this.actuation.radius + .075 : resolveDefaultVehicleModel(defaultModelId).referenceSizeMeters;
      this.radius = (this.bounds.isEmpty() ? 0 : this.bounds.getSize(new Vector3()).length() / 2) + this.modelRadius;
      this.updateHelpers(true);
      if (!this.manualCamera && !config.camera) this.fit();
    }
    const track = data?.position ?? null;
    const target = data?.desired?.position ?? null;
    const first = track?.length && config.position
      ? positionToScene(track.values(0), config.position.frame, positionScale(config.position))
      : desiredPosition(target?.first() ?? null, config.desired?.position);
    const nextOrigin = new Vector3(...(first ?? [0, 0, 0]));
    if (!nextOrigin.equals(this.origin)) {
      if (this.manualCamera) {
        const shift = this.origin.clone().sub(nextOrigin);
        this.camera.position.add(shift); this.controls.target.add(shift);
      }
      this.origin.copy(nextOrigin);
    }
    const origin = this.origin.toArray();
    const actualChanged = this.path.update(track, JSON.stringify([config.position, origin]), this.origin,
      index => track && config.position ? positionToScene(track.values(index), config.position.frame, positionScale(config.position)) : null);
    const desiredChanged = this.desiredPath.update(target?.track ?? null, JSON.stringify([config.desired?.position, origin]), this.origin,
      index => desiredPosition(target?.at(index) ?? null, config.desired?.position));
    if (actualChanged || desiredChanged) {
      this.bounds.copy(this.path.bounds).union(this.desiredPath.bounds);
      this.radius = (this.bounds.isEmpty() ? 0 : this.bounds.getSize(new Vector3()).length() / 2) + this.modelRadius;
      this.updateHelpers();
      if (!this.manualCamera && !config.camera) this.fit();
    }
    if (config.camera !== this.savedCamera) {
      this.savedCamera = config.camera;
      this.manualCamera = Boolean(config.camera);
      if (config.camera) {
        this.camera.position.fromArray(config.camera.position).sub(this.origin);
        this.controls.target.fromArray(config.camera.target).sub(this.origin);
        this.configureCamera(); this.controls.update();
      } else this.fit();
    }
    this.setTime(this.time, this.live, this.freshnessTime);
  }

  setTime(time: number, live: boolean, freshnessTime = time): void {
    this.time = time; this.live = live; this.freshnessTime = freshnessTime;
    const config = this.config;
    if (!config) { this.marker.visible = this.actuation.root.visible = this.desiredModel.root.visible = this.desiredMarker.visible = false; this.schedule(); return; }
    const position = samplePosition(this.data?.position ?? null, config.position, time, live);
    const attitude = sampleAttitude(this.data?.attitude ?? null, config.attitude, time, live);
    const commands = config.actuation;
    const standalone = !config.position && !config.attitude && Boolean(commands && (this.geometry || this.data?.actuation?.range));
    const oriented = Boolean(attitude && (!config.position || position)) || standalone;
    // A captured airframe remains inspectable before pose telemetry starts (for example, disarmed).
    // Missing references use an explicit origin/neutral preview; target vectors still need their pose.
    this.actuation.root.visible = oriented || Boolean(this.geometry);
    this.marker.visible = Boolean(position && !this.actuation.root.visible);
    const point = position ? new Vector3().fromArray(position).sub(this.origin) : new Vector3();
    this.marker.position.copy(point);
    this.actuation.root.position.copy(point);
    if (attitude) this.actuation.root.quaternion.set(attitude[1], attitude[2], attitude[3], attitude[0]);
    else this.actuation.root.quaternion.identity();
    const actuation = commands ?? fallbackActuation;
    const frame = sampleActuation(actuation, this.data?.actuation ?? null, time, freshnessTime);
    this.actuation.update(actuation, oriented ? frame : { ...frame, thrust: null, torque: null, motors: null });
    if (this.actuation.root.visible && !this.manualCamera && !config.camera) {
      const extent = (this.bounds.isEmpty() ? 0 : this.bounds.getSize(new Vector3()).length() / 2) + Math.max(this.modelRadius, this.actuation.extent);
      if (extent > this.radius * 1.05) { this.radius = extent; this.updateHelpers(); this.fit(); }
    }
    const desired = sampleDesired(config.desired, this.data?.desired, time, freshnessTime);
    const desiredPoint = config.desired?.position ? desired.position : position;
    const anchored = desiredPoint !== null || !config.position && !config.desired?.position;
    this.desiredModel.root.visible = Boolean(desired.attitude && anchored);
    this.desiredModel.root.position.copy(desiredPoint ? new Vector3(...desiredPoint).sub(this.origin) : new Vector3());
    if (desired.attitude) this.desiredModel.root.quaternion.set(desired.attitude[1], desired.attitude[2], desired.attitude[3], desired.attitude[0]);
    // setGeometry keeps the desired model at neutral joint angles; only its body pose changes here.
    this.desiredMarker.visible = Boolean(desired.position && !this.desiredModel.root.visible);
    if (desired.position) this.desiredMarker.position.fromArray(desired.position).sub(this.origin);
    this.path.setTime(time); this.desiredPath.setTime(time);
    this.schedule();
  }

  private updateHelpers(force = false): void {
    const size = Math.max(1, 10 ** Math.ceil(Math.log10(this.radius * 2)));
    if (!force && size === this.lastHelperSize) return;
    this.lastHelperSize = size;
    this.scene.remove(this.helpers); disposeSceneObject(this.helpers); this.helpers = new Group();
    const colors = this.colors();
    const grid = createMeterGrid(Math.max(10, size), colors.grid);
    this.helpers.add(grid, new AxesHelper(size / 4));
    const axisSize = size / 4;
    for (const [label, position] of [['X / E', [axisSize, 0, 0]], ['Y / N', [0, axisSize, 0]], ['Z / Up', [0, 0, axisSize]]] as [string, Vector3Tuple][]) {
      const sprite = axisLabel(label, colors.text, size / 12); sprite.position.fromArray(position); this.helpers.add(sprite);
    }
    this.scene.add(this.helpers);
  }

  private configureCamera(): void {
    this.camera.near = Math.max(0.00001, this.radius / 10000); this.camera.far = Math.max(100, this.radius * 300);
    this.controls.minDistance = Math.max(0.001, this.radius / 1000); this.controls.maxDistance = Math.max(100, this.radius * 100);
    this.camera.updateProjectionMatrix();
  }
  private fit(): void {
    const center = this.bounds.isEmpty() ? new Vector3() : this.bounds.getCenter(new Vector3());
    const radius = Math.max(this.radius, this.modelRadius) / Math.min(1, this.camera.aspect);
    this.controls.target.copy(center); this.camera.position.copy(center).add(new Vector3(this.geometry ? -1.5 : 1.5, -2, 1.5).multiplyScalar(radius));
    this.configureCamera(); this.controls.update(); this.schedule();
  }
  resetView(): void {
    this.manualCamera = false; this.savedCamera = null;
    this.radius = (this.bounds.isEmpty() ? 0 : this.bounds.getSize(new Vector3()).length() / 2)
      + Math.max(this.modelRadius, this.actuation.root.visible ? this.actuation.extent : 0);
    this.fit(); this.callbacks.camera(null);
  }
  private markManual = (): void => { this.manualCamera = true; };
  private commitCamera = (): void => { this.callbacks.camera(this.cameraState()); };
  cameraState(): SpatialCameraState | null {
    return this.manualCamera ? { position: this.camera.position.clone().add(this.origin).toArray(), target: this.controls.target.clone().add(this.origin).toArray() } : null;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * ratio)), height = Math.max(1, Math.round(rect.height * ratio));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.path.resize(ratio); this.desiredPath.resize(ratio);
    this.camera.aspect = width / height;
    if (!this.manualCamera && !this.config?.camera) this.fit();
    else { this.camera.updateProjectionMatrix(); this.schedule(); }
  }

  private schedule = (): void => {
    if (this.disposed || this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.camera.updateMatrixWorld();
      for (const marker of [this.marker, this.desiredMarker]) {
        if (!marker.visible) continue;
        const depth = -this.markerCameraPosition.copy(marker.position).applyMatrix4(this.camera.matrixWorldInverse).z;
        const viewHeight = 2 * Math.max(0, depth) * Math.tan(this.camera.fov * Math.PI / 360);
        const diameter = marker === this.marker ? POSITION_MARKER_DIAMETER_PX : 14;
        marker.scale.setScalar(diameter * (window.devicePixelRatio || 1) * viewHeight / this.canvas.height);
      }
      try {
        this.camera.updateMatrixWorld(); this.scene.updateMatrixWorld(true);
        this.surface.surface.draw(this.scene, this.camera, this.context, this.canvas.width, this.canvas.height);
        this.actuation.projectLabels(this.camera, this.canvas.clientWidth, this.canvas.clientHeight);
      }
      catch (error) { this.callbacks.error(String(error)); }
    });
  };

  dispose(): void {
    this.disposed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.observer.disconnect(); this.controls.dispose();
    window.removeEventListener(THEME_CHANGE_EVENT, this.changeTheme);
    this.scene.remove(this.actuation.root, this.desiredModel.root, this.path.root, this.desiredPath.root);
    this.actuation.dispose(); this.desiredModel.dispose(); this.path.dispose(); this.desiredPath.dispose();
    disposeSceneObject(this.scene); this.surface.release();
  }
}
