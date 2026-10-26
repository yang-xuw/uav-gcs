import { ArrowHelper, Camera, Group, Vector3 } from 'three';
import type { ActuatorGeometry, VehicleModelLine } from '../../../../models/actuatorGeometry';
import type { SpatialActuationConfig } from '../../../../models/spatialActuation';
import type { Vector3Tuple } from '../../../../models/spatialPlot';
import { resolveDefaultVehicleModel } from '../../../../models/vehicleModels/registry';
import { resolveActuatorGeometry } from '../../../../services/actuatorGeometry';
import { ActuatorModel, actuatorModelBounds, actuatorThemeColor } from '../../scene/ActuatorModel';
import { disposeSceneObject } from '../../scene/disposeSceneObject';
import type { ActuationFrame } from './data';

function setArrow(arrow: ArrowHelper, vector: Vector3Tuple | null, scale: number) {
  const length = vector ? Math.hypot(...vector) : 0;
  arrow.visible = Boolean(vector && Number.isFinite(length) && length > 1e-10 && scale > 0);
  if (!arrow.visible || !vector) return;
  arrow.setDirection(new Vector3(...vector).multiplyScalar(1 / length));
  const shown = Math.min(10, length * scale);
  arrow.setLength(shown, Math.min(shown * .25, .06), Math.min(shown * .12, .025));
}

/** Adds body FLU telemetry overlays to the shared model. The parent supplies its world pose. */
export class ActuationObjects {
  readonly root = new Group();
  private presentation = new Group();
  private model: ActuatorModel;
  private thrust = new ArrowHelper(new Vector3(0, 0, -1), new Vector3(), .4);
  private torque = new ArrowHelper(new Vector3(0, 0, 1), new Vector3(), .3);
  private geometry!: ActuatorGeometry;
  private hasGeometry = false;
  private markerScale = 1;
  private bodyLines: VehicleModelLine[] | undefined;
  radius = .2;
  extent = .2;

  constructor(labels?: HTMLElement, appearance: 'normal' | 'desired' = 'normal') {
    this.root.name = 'plot-airframe';
    this.thrust.name = 'thrust-command'; this.torque.name = 'torque-command';
    this.model = new ActuatorModel(labels, undefined, appearance);
    this.presentation.add(this.model.root);
    this.root.add(this.presentation, this.thrust, this.torque);
    this.thrust.visible = this.torque.visible = false;
    this.setGeometry(null);
    this.refreshTheme();
  }

  setGeometry(geometry: ActuatorGeometry | null, defaultModelId?: string) {
    const definition = resolveDefaultVehicleModel(defaultModelId);
    this.hasGeometry = Boolean(geometry);
    this.geometry = geometry ?? definition.geometry;
    this.bodyLines = geometry ? undefined : definition.bodyLines;
    const layout = resolveActuatorGeometry(this.geometry, {});
    this.markerScale = Math.max(.1, actuatorModelBounds(this.geometry, layout, this.bodyLines).getSize(new Vector3()).length());
    this.model.update(this.geometry, layout, {
      markerScale: this.markerScale, bodyLines: this.bodyLines, showActuatorLabels: false,
    });
    const bounds = this.model.bounds();
    const size = bounds.getSize(new Vector3());
    const scale = geometry ? 1 : definition.referenceSizeMeters / Math.max(.001, size.x, size.y);
    this.presentation.scale.setScalar(scale);
    this.radius = Math.max(bounds.min.length(), bounds.max.length()) * scale;
    this.extent = this.radius;
  }

  update(config: SpatialActuationConfig, frame: ActuationFrame) {
    setArrow(this.thrust, config.thrust?.enabled ? frame.thrust : null, config.thrust?.scale ?? 0);
    setArrow(this.torque, config.torque?.enabled ? frame.torque : null, config.torque?.scale ?? 0);
    this.extent = Math.max(this.radius,
      this.thrust.visible && frame.thrust ? Math.min(10, Math.hypot(...frame.thrust) * (config.thrust?.scale ?? 0)) + .04 : 0,
      this.torque.visible && frame.torque ? Math.min(10, Math.hypot(...frame.torque) * (config.torque?.scale ?? 0)) + .04 : 0);
    // Default models illustrate attitude; guessed rotor positions must not receive real actuator targets.
    if (!this.hasGeometry) return;
    // Missing targets leave joints at the model's defined zero pose, not a measured angle.
    // Keep the telemetry nullable so the readout can distinguish this preview from valid targets.
    const angles: Record<number, number> = {};
    if (config.servos?.enabled) {
      for (const [index, value] of (frame.servos ?? []).entries()) {
        if (Number.isFinite(value)) angles[index] = value;
      }
    }
    const layout = resolveActuatorGeometry(this.geometry, angles);
    const peak = frame.motors?.unit === 'rpm' ? Math.max(1, ...frame.motors.values) : 1;
    const targets = config.motors?.enabled ? new Map<number, number>() : undefined;
    for (const motor of layout.motors) {
      const value = frame.motors?.values[motor.index];
      const knownDirection = !config.servos?.enabled || motor.servos.every(servo => Object.hasOwn(angles, servo - 1));
      if (targets && value !== undefined && knownDirection) targets.set(motor.index, Math.min(10, Math.max(0, value / peak * (config.motors?.scale ?? 0))));
      this.extent = Math.max(this.extent, Math.hypot(...motor.position) + .2 * this.markerScale + (targets?.get(motor.index) ?? 0));
    }
    this.model.update(this.geometry, layout, { markerScale: this.markerScale, motorTargets: targets, showActuatorLabels: false });
  }

  refreshTheme() {
    this.model.refreshTheme();
    this.thrust.setColor(actuatorThemeColor('emerald-400'));
    this.torque.setColor(actuatorThemeColor('amber-400'));
  }

  projectLabels(camera: Camera, width: number, height: number) { this.model.projectLabels(camera, width, height); }

  dispose() {
    this.presentation.remove(this.model.root);
    this.model.dispose();
    disposeSceneObject(this.root); this.root.clear();
  }
}
