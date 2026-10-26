import { AmbientLight, AxesHelper, Box3, Color, DirectionalLight, DynamicDrawUsage, Group, InstancedInterleavedBuffer,
  InterleavedBufferAttribute, Mesh, MeshLambertMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { SpatialCameraState, SpatialPlotConfig, Vector3Tuple } from '../../../models/spatialPlot';
import { THEME_CHANGE_EVENT } from '../../../services/theme';
import type { SpatialData } from './data';
import type { FrameTrack } from './frames';
import { positionScale, sampleAttitude, samplePosition } from './pose';
import { positionToScene } from '../../../services/spatialCoordinates';
import { axisLabel, createMeterGrid, disposeSceneObject } from './sceneObjects';
import { SceneSurface } from '../scene/SceneSurface';
import { ActuationObjects } from './actuation/ActuationObjects';
import { sampleActuation } from './actuation/data';
import type { ActuatorGeometry } from '../../../models/actuatorGeometry';
import { resolveDefaultVehicleModel } from '../../../models/vehicleModels/registry';
import { defaultActuationConfig } from './actuation/config';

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
  private fullPath = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ transparent: true, opacity: 0.25, depthWrite: false }));
  private pastPath = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ transparent: true, depthWrite: false }));
  private origin = new Vector3();
  private bounds = new Box3();
  private vertices = new Float32Array(0);
  private attribute: InstancedInterleavedBuffer | null = null;
  private segmentEnds: number[] = [];
  private builtFrames = 0;
  private track: FrameTrack | null = null;
  private generation = -1;
  private gap = 0;
  private positionSignature = '';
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
    this.fullPath.geometry.instanceCount = this.pastPath.geometry.instanceCount = 0;
    this.fullPath.visible = this.pastPath.visible = false;
    this.pastPath.renderOrder = 1;
    this.scene.add(this.marker, this.fullPath, this.pastPath, this.helpers, this.actuation.root);
    try {
      this.surface = SceneSurface.acquire(error => { this.surfaceError = error; callbacks.error(error ?? this.dataError); if (!error) this.schedule(); });
    } catch (error) {
      this.controls.dispose(); this.scene.remove(this.actuation.root); this.actuation.dispose(); disposeSceneObject(this.scene); throw error;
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
    this.fullPath.material.color.set(colors.line); this.pastPath.material.color.set(colors.line); this.marker.material.color.set(colors.line);
    this.actuation.refreshTheme();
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
      this.modelRadius = geometry ? this.actuation.radius + .075 : resolveDefaultVehicleModel(defaultModelId).referenceSizeMeters;
      this.radius = (this.bounds.isEmpty() ? 0 : this.bounds.getSize(new Vector3()).length() / 2) + this.modelRadius;
      this.updateHelpers(true);
      if (!this.manualCamera && !config.camera) this.fit();
    }
    const track = data?.position ?? null;
    const signature = JSON.stringify(config.position);
    let reset = false;
    if (track !== this.track || (track?.generation ?? -1) !== this.generation || signature !== this.positionSignature
      || (track?.gapSeconds ?? 0) !== this.gap || (track?.length && this.builtFrames === 0)) {
      reset = true;
      this.track = track; this.generation = track?.generation ?? -1; this.positionSignature = signature; this.gap = track?.gapSeconds ?? 0;
      this.builtFrames = 0; this.segmentEnds = []; this.bounds.makeEmpty();
      const previousOrigin = this.origin.clone();
      this.origin.set(0, 0, 0);
      if (track?.length && config.position) this.origin.fromArray(positionToScene(track.values(0), config.position.frame, positionScale(config.position)));
      if (this.manualCamera) {
        const shift = previousOrigin.sub(this.origin);
        this.camera.position.add(shift); this.controls.target.add(shift);
      }
      this.radius = this.modelRadius;
      this.fullPath.geometry.dispose(); this.pastPath.geometry.dispose();
      this.fullPath.geometry = new LineSegmentsGeometry(); this.pastPath.geometry = new LineSegmentsGeometry();
      this.vertices = new Float32Array(0); this.attribute = null;
      this.fullPath.geometry.instanceCount = this.pastPath.geometry.instanceCount = 0;
      this.fullPath.visible = this.pastPath.visible = false;
    }
    if (track && config.position && track.length > this.builtFrames) {
      const previousCount = this.segmentEnds.length;
      const point = (index: number) => new Vector3().fromArray(positionToScene(track.values(index), config.position!.frame, positionScale(config.position!))).sub(this.origin);
      for (let index = this.builtFrames; index < track.length; index++) {
        const current = point(index);
        if (![current.x, current.y, current.z].every(value => Number.isFinite(value) && Math.abs(value) < 1e30)) throw new Error('Position span is too large for the 3D view.');
        this.bounds.expandByPoint(current);
        if (!index || track.time(index)! - track.time(index - 1)! > track.gapSeconds) continue;
        const previous = point(index - 1);
        this.reserve(this.segmentEnds.length + 1);
        const offset = this.segmentEnds.length * 6;
        previous.toArray(this.vertices, offset); current.toArray(this.vertices, offset + 3);
        this.segmentEnds.push(index);
      }
      this.builtFrames = track.length;
      this.fullPath.geometry.instanceCount = this.segmentEnds.length;
      this.fullPath.visible = this.segmentEnds.length > 0;
      if (this.attribute && this.segmentEnds.length > previousCount) {
        this.attribute.addUpdateRange(previousCount * 6, (this.segmentEnds.length - previousCount) * 6);
        this.attribute.needsUpdate = true;
      }
      this.radius = this.bounds.getSize(new Vector3()).length() / 2 + this.modelRadius;
      this.updateHelpers();
      if (!this.manualCamera && !config.camera) this.fit();
    }
    if (reset && !track?.length) {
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

  private reserve(segments: number): void {
    if (segments * 6 <= this.vertices.length) return;
    const array = new Float32Array(Math.max(1024, 2 ** Math.ceil(Math.log2(segments))) * 6);
    array.set(this.vertices.subarray(0, this.segmentEnds.length * 6)); this.vertices = array;
    // Both geometries share one attribute and are replaced/disposed together.
    this.fullPath.geometry.dispose(); this.pastPath.geometry.dispose();
    this.attribute = new InstancedInterleavedBuffer(array, 6).setUsage(DynamicDrawUsage);
    const start = new InterleavedBufferAttribute(this.attribute, 3, 0);
    const end = new InterleavedBufferAttribute(this.attribute, 3, 3);
    this.fullPath.geometry = new LineSegmentsGeometry().setAttribute('instanceStart', start).setAttribute('instanceEnd', end);
    this.pastPath.geometry = new LineSegmentsGeometry().setAttribute('instanceStart', start).setAttribute('instanceEnd', end);
    this.fullPath.frustumCulled = this.pastPath.frustumCulled = false;
  }

  setTime(time: number, live: boolean, freshnessTime = time): void {
    this.time = time; this.live = live; this.freshnessTime = freshnessTime;
    const config = this.config;
    if (!config) { this.marker.visible = this.actuation.root.visible = false; this.schedule(); return; }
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
    const frameIndex = this.data?.position?.indexAt(time) ?? -1;
    let low = 0, high = this.segmentEnds.length;
    while (low < high) { const mid = (low + high) >>> 1; if (this.segmentEnds[mid] <= frameIndex) low = mid + 1; else high = mid; }
    this.pastPath.geometry.instanceCount = low;
    this.pastPath.visible = low > 0;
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
    this.fullPath.material.linewidth = 1.5 * ratio; this.pastPath.material.linewidth = 2 * ratio;
    this.camera.aspect = width / height;
    if (!this.manualCamera && !this.config?.camera) this.fit();
    else { this.camera.updateProjectionMatrix(); this.schedule(); }
  }

  private schedule = (): void => {
    if (this.disposed || this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.marker.visible) {
        this.camera.updateMatrixWorld();
        const depth = -this.markerCameraPosition.copy(this.marker.position).applyMatrix4(this.camera.matrixWorldInverse).z;
        const viewHeight = 2 * Math.max(0, depth) * Math.tan(this.camera.fov * Math.PI / 360);
        this.marker.scale.setScalar(POSITION_MARKER_DIAMETER_PX * (window.devicePixelRatio || 1) * viewHeight / this.canvas.height);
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
    this.scene.remove(this.actuation.root); this.actuation.dispose();
    disposeSceneObject(this.scene); this.surface.release();
  }
}
