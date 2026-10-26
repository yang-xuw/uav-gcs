import type { PlotAxisRange } from '../../../../models/plot';
import type { DesiredAttitudeReference, DesiredPositionReference, DesiredPoseReferences, QuaternionTuple, Vector3Tuple } from '../../../../models/spatialPlot';
import { attitudeToScene, positionToScene } from '../../../../services/spatialCoordinates';
import { FrameTrack, type ScalarPoint, type ScalarSeries } from '../frames';
import { positionScale } from '../pose';
import { desiredReferenceKeys } from './config';

type Reference = DesiredPositionReference | DesiredAttitudeReference;
const empty: ScalarSeries = { identity: {}, length: 0, at: () => undefined };
const samePoint = (a?: ScalarPoint, b?: ScalarPoint) => a?.time === b?.time && Object.is(a?.value, b?.value);

/** A command clock/mask anchors every record, including invalidation records with absent/NaN fields. */
export class DesiredTrack {
  readonly track: FrameTrack;
  private reference: Reference;
  private keys: string[];
  private components: number;
  private anchor: number;
  private clock: number;
  private positions: number[] = [];
  private previous: { length: number; first?: ScalarPoint; last?: ScalarPoint }[] = [];
  private freshIndices: number[] = [];
  private lastClock: number | undefined;
  private firstValidIndex = -1;
  private checked = 0;

  constructor(reference: Reference) {
    this.reference = reference;
    this.keys = desiredReferenceKeys(reference);
    this.components = 'kind' in reference && reference.kind === 'quaternion' ? 4 : 3;
    this.clock = reference.clock ? this.keys.indexOf(reference.clock) : -1;
    this.anchor = this.clock >= 0 ? this.clock : reference.validity ? this.components : 0;
    this.track = new FrameTrack(this.keys.length, true);
  }

  update(sources: Map<string, ScalarSeries>): this {
    const series = this.keys.map(key => sources.get(key) ?? empty);
    const lastTime = this.track.time(this.track.length - 1) ?? -Infinity;
    const append = series.length === this.previous.length && series.every((source, index) => {
      const old = this.previous[index];
      // A component arriving after its clock must repair the incomplete tail, not stay missing forever.
      const late = source.length > old.length && (source.at(old.length)?.time ?? Infinity) <= lastTime;
      return !late && source.length >= old.length && (!old.length || samePoint(source.at(0), old.first) && samePoint(source.at(old.length - 1), old.last));
    });
    if (!append) {
      this.track.clear(); this.positions = series.map(() => 0); this.freshIndices = [];
      this.lastClock = undefined; this.firstValidIndex = -1; this.checked = 0;
    }
    const anchor = series[this.anchor] ?? empty;
    while (this.positions[this.anchor] < anchor.length) {
      const point = anchor.at(this.positions[this.anchor])!;
      if (!Number.isFinite(point.time)) { this.positions[this.anchor]++; continue; }
      const values = series.map((source, index) => {
        while (this.positions[index] < source.length && source.at(this.positions[index])!.time < point.time) this.positions[index]++;
        const value = source.at(this.positions[index]);
        if (!value || value.time !== point.time) return NaN;
        this.positions[index]++;
        return value.value;
      });
      const clock = this.clock < 0 ? undefined : values[this.clock];
      const fresh = this.clock < 0 || clock !== this.lastClock;
      const index = this.track.length;
      this.track.append(point.time, values);
      if (this.track.length > index) this.freshIndices.push(fresh ? index : this.freshIndices[index - 1]);
      this.lastClock = clock;
    }
    this.previous = series.map(source => ({ length: source.length, first: source.at(0), last: source.at(source.length - 1) }));
    return this;
  }

  private valid(values: number[]): boolean {
    if (values.length !== this.keys.length || !values.every(Number.isFinite)) return false;
    const validity = this.reference.validity;
    if (!validity) return true;
    const mask = values[this.components];
    if (!Number.isInteger(mask) || mask < 0 || mask > 65535) return false;
    if (validity.kind === 'mavlink-attitude') return (mask & 128) === 0;
    return (mask & 7) === 0 && values[this.components + 1] === 1;
  }

  at(index: number, freshnessTime = this.track.time(index) ?? Infinity): number[] | null {
    if (index < 0 || index >= this.track.length || !this.valid(this.track.values(index))) return null;
    const fresh = this.freshIndices[index];
    if (freshnessTime - this.track.time(fresh)! > this.track.gapSeconds) return null;
    const values = this.track.values(fresh);
    return this.valid(values) ? values.slice(0, this.components) : null;
  }
  sample(time: number, freshnessTime = time): number[] | null { return this.at(this.track.indexAt(time), freshnessTime); }
  first(): number[] | null {
    while (this.firstValidIndex < 0 && this.checked < this.track.length) {
      if (this.at(this.checked)) this.firstValidIndex = this.checked;
      this.checked++;
    }
    return this.firstValidIndex >= 0 ? this.at(this.firstValidIndex) : null;
  }
}

export interface DesiredPoseData {
  position: DesiredTrack | null;
  attitude: DesiredTrack | null;
  range: PlotAxisRange | null;
}
export class DesiredDataBuilder {
  private position: DesiredTrack | null;
  private attitude: DesiredTrack | null;
  constructor(config: DesiredPoseReferences | undefined) {
    this.position = config?.position && desiredReferenceKeys(config.position).length ? new DesiredTrack(config.position) : null;
    this.attitude = config?.attitude && desiredReferenceKeys(config.attitude).length ? new DesiredTrack(config.attitude) : null;
  }
  update(sources: Map<string, ScalarSeries>): DesiredPoseData {
    const position = this.position?.update(sources) ?? null, attitude = this.attitude?.update(sources) ?? null;
    const tracks = [position?.track, attitude?.track].filter((track): track is FrameTrack => Boolean(track?.length));
    const range = tracks.length ? { min: Math.min(...tracks.map(track => track.time(0)!)), max: Math.max(...tracks.map(track => track.time(track.length - 1)!)) } : null;
    return { position, attitude, range };
  }
}

export function desiredPosition(values: number[] | null, reference: DesiredPositionReference | null | undefined): Vector3Tuple | null {
  return values && reference ? positionToScene(values, reference.frame, positionScale(reference)) : null;
}
export function sampleDesired(config: DesiredPoseReferences | undefined, data: DesiredPoseData | null | undefined, time: number, freshnessTime = time): {
  position: Vector3Tuple | null; attitude: QuaternionTuple | null;
} {
  const position = desiredPosition(data?.position?.sample(time, freshnessTime) ?? null, config?.position);
  const values = data?.attitude?.sample(time, freshnessTime);
  const attitude = values && config?.attitude ? attitudeToScene(values, config.attitude) : null;
  return { position, attitude: attitude ? [attitude.w, attitude.x, attitude.y, attitude.z] : null };
}
