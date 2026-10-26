import { Box3, DynamicDrawUsage, Group, InstancedInterleavedBuffer, InterleavedBufferAttribute, Vector3 } from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { Vector3Tuple } from '../../../models/spatialPlot';
import type { FrameTrack } from './frames';
import { disposeSceneObject } from '../scene/disposeSceneObject';

/** Incremental GPU buffers for measured paths and desired-position sequences. */
export class PositionTrail {
  readonly root = new Group();
  readonly bounds = new Box3();
  private full: LineSegments2;
  private past: LineSegments2;
  private track: FrameTrack | null = null;
  private signature = '';
  private generation = -1;
  private gap = 0;
  private built = 0;
  private ends: number[] = [];
  private vertices = new Float32Array(0);
  private distances = new Float32Array(0);
  private attribute: InstancedInterleavedBuffer | null = null;
  private distanceAttribute: InstancedInterleavedBuffer | null = null;
  private distance = 0;
  private dashed: boolean;

  constructor(name: string, dashed = false) {
    this.root.name = name; this.dashed = dashed;
    const material = (opacity: number) => new LineMaterial({ transparent: true, opacity, depthWrite: false, dashed, dashSize: .12, gapSize: .08 });
    this.full = new LineSegments2(new LineSegmentsGeometry(), material(.2));
    this.past = new LineSegments2(new LineSegmentsGeometry(), material(.9));
    this.full.geometry.instanceCount = this.past.geometry.instanceCount = 0;
    this.full.visible = this.past.visible = false; this.past.renderOrder = 1;
    this.root.add(this.full, this.past);
  }

  update(track: FrameTrack | null, signature: string, origin: Vector3, pointAt: (index: number) => Vector3Tuple | null): boolean {
    const reset = track !== this.track || signature !== this.signature || (track?.generation ?? -1) !== this.generation || (track?.gapSeconds ?? 0) !== this.gap;
    if (reset) {
      this.track = track; this.signature = signature; this.generation = track?.generation ?? -1; this.gap = track?.gapSeconds ?? 0;
      this.built = 0; this.ends = []; this.distance = 0; this.bounds.makeEmpty();
      this.full.geometry.instanceCount = this.past.geometry.instanceCount = 0;
      this.full.visible = this.past.visible = false;
    }
    if (!track || track.length === this.built) return reset;
    const point = (index: number) => {
      const value = pointAt(index);
      if (!value) return null;
      const result = new Vector3(...value).sub(origin);
      if (!result.toArray().every(value => Number.isFinite(value) && Math.abs(value) < 1e30)) throw new Error('Position span is too large for the 3D view.');
      return result;
    };
    const previousCount = this.ends.length;
    let previous = this.built ? point(this.built - 1) : null;
    for (let index = this.built; index < track.length; index++) {
      const current = point(index);
      if (current) this.bounds.expandByPoint(current);
      if (current && previous && index && track.time(index)! - track.time(index - 1)! <= track.gapSeconds) {
        const count = this.ends.length;
        this.reserve(count + 1);
        previous.toArray(this.vertices, count * 6); current.toArray(this.vertices, count * 6 + 3);
        if (this.dashed) {
          this.distances[count * 2] = this.distance;
          this.distance += current.distanceTo(previous);
          this.distances[count * 2 + 1] = this.distance;
        }
        this.ends.push(index);
      } else this.distance = 0;
      previous = current;
    }
    this.built = track.length;
    this.full.geometry.instanceCount = this.ends.length;
    this.full.visible = this.ends.length > 0;
    if (this.attribute && this.ends.length > previousCount) {
      this.attribute.addUpdateRange(previousCount * 6, (this.ends.length - previousCount) * 6); this.attribute.needsUpdate = true;
      if (this.distanceAttribute) { this.distanceAttribute.addUpdateRange(previousCount * 2, (this.ends.length - previousCount) * 2); this.distanceAttribute.needsUpdate = true; }
    }
    return true;
  }

  private reserve(segments: number) {
    if (segments * 6 <= this.vertices.length) return;
    const capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(segments)));
    const vertices = new Float32Array(capacity * 6); vertices.set(this.vertices); this.vertices = vertices;
    this.full.geometry.dispose(); this.past.geometry.dispose();
    this.attribute = new InstancedInterleavedBuffer(vertices, 6).setUsage(DynamicDrawUsage);
    const start = new InterleavedBufferAttribute(this.attribute, 3, 0), end = new InterleavedBufferAttribute(this.attribute, 3, 3);
    if (this.dashed) {
      const distances = new Float32Array(capacity * 2); distances.set(this.distances); this.distances = distances;
      this.distanceAttribute = new InstancedInterleavedBuffer(distances, 2).setUsage(DynamicDrawUsage);
    }
    for (const line of [this.full, this.past]) {
      line.geometry = new LineSegmentsGeometry().setAttribute('instanceStart', start).setAttribute('instanceEnd', end);
      if (this.distanceAttribute) line.geometry.setAttribute('instanceDistanceStart', new InterleavedBufferAttribute(this.distanceAttribute, 1, 0))
        .setAttribute('instanceDistanceEnd', new InterleavedBufferAttribute(this.distanceAttribute, 1, 1));
      line.frustumCulled = false;
    }
  }

  setTime(time: number) {
    const frame = this.track?.indexAt(time) ?? -1;
    let low = 0, high = this.ends.length;
    while (low < high) { const mid = (low + high) >>> 1; if (this.ends[mid] <= frame) low = mid + 1; else high = mid; }
    this.past.geometry.instanceCount = low; this.past.visible = low > 0;
  }
  color(color: string) { this.full.material.color.set(color); this.past.material.color.set(color); }
  resize(ratio: number) { this.full.material.linewidth = 1.5 * ratio; this.past.material.linewidth = 2 * ratio; }
  dispose() { disposeSceneObject(this.root); this.root.clear(); }
}
