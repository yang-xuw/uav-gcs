import type { PlotAxisRange } from '../../../../models/plot';
import type { MotorCommandReference, ServoCommandReference, SpatialActuationConfig, VectorCommandReference } from '../../../../models/spatialActuation';
import type { Vector3Tuple } from '../../../../models/spatialPlot';
import { vectorToModelBody } from '../../../../services/spatialCoordinates';
import { FrameTrackBuilder, type FrameTrack, type ScalarSeries } from '../frames';

type Reference = VectorCommandReference | MotorCommandReference | ServoCommandReference;

export class CommandTrack {
  private builder: FrameTrackBuilder;
  private freshTimes: number[] = [];
  private freshIndices: number[] = [];
  private processed = 0;
  private generation = -1;
  private lastClock: number | undefined;
  private clock: number;
  readonly components: number;
  track: FrameTrack;

  constructor(components: number, clock: number) {
    this.components = components; this.clock = clock;
    this.builder = new FrameTrackBuilder(components); this.track = this.builder.track;
  }
  update(series: ScalarSeries[]) {
    const track = this.builder.update(series);
    if (track.generation !== this.generation) {
      this.generation = track.generation; this.processed = 0; this.freshTimes = []; this.freshIndices = []; this.lastClock = undefined;
    }
    for (let index = this.processed; index < track.length; index++) {
      const clock = this.clock < 0 ? undefined : track.values(index)[this.clock];
      const fresh = this.clock < 0 || clock !== this.lastClock;
      this.freshTimes.push(fresh ? track.time(index)! : this.freshTimes[index - 1]);
      this.freshIndices.push(fresh ? index : this.freshIndices[index - 1]);
      this.lastClock = clock;
    }
    this.processed = track.length;
    return this;
  }
  sample(time: number, freshnessTime = time): number[] | null {
    const index = this.track.indexAt(time);
    if (index < 0 || freshnessTime - this.freshTimes[index] > this.track.gapSeconds) return null;
    return this.track.values(this.freshIndices[index]);
  }
}

export interface ActuationData {
  thrust: CommandTrack | null;
  torque: CommandTrack | null;
  motors: CommandTrack | null;
  servos: CommandTrack | null;
  range: PlotAxisRange | null;
}

export class ActuationDataBuilder {
  private tracks = new Map<string, CommandTrack>();
  update(config: SpatialActuationConfig, sources: Map<string, ScalarSeries>): ActuationData {
    const build = (name: string, reference: Reference | null): CommandTrack | null => {
      if (!reference?.enabled || !reference.fields.length || !reference.fields.every(Boolean)) return null;
      const keys = [...reference.fields, ...('count' in reference && reference.count ? [reference.count] : []),
        ...('unitField' in reference && reference.unitField ? [reference.unitField] : []), ...(reference.clock ? [reference.clock] : [])];
      if (keys.some(key => !sources.has(key))) return null;
      const id = JSON.stringify([name, keys]);
      let track = this.tracks.get(id);
      if (!track) { track = new CommandTrack(keys.length, reference.clock ? keys.length - 1 : -1); this.tracks.set(id, track); }
      return track.update(keys.map(key => sources.get(key)!));
    };
    const thrust = build('thrust', config.thrust), torque = build('torque', config.torque);
    const motors = build('motors', config.motors), servos = build('servos', config.servos);
    const active = [thrust, torque, motors, servos].filter((track): track is CommandTrack => Boolean(track?.track.length));
    const range = active.length ? {
      min: Math.min(...active.map(value => value.track.time(0)!)),
      max: Math.max(...active.map(value => value.track.time(value.track.length - 1)!)),
    } : null;
    return { thrust, torque, motors, servos, range };
  }
}

export interface ActuationFrame {
  /** Body FLU vectors; source messages retain their wire-frame values. */
  thrust: Vector3Tuple | null;
  torque: Vector3Tuple | null;
  motors: { values: number[]; unit: 'normalized' | 'rpm' } | null;
  servos: number[] | null;
}

export function sampleActuation(config: SpatialActuationConfig, data: ActuationData | null, time: number, freshnessTime = time): ActuationFrame {
  const vector = (reference: VectorCommandReference | null, track: CommandTrack | null | undefined): Vector3Tuple | null => {
    const values = reference?.enabled && track?.sample(time, freshnessTime);
    if (!values || !reference) return null;
    return vectorToModelBody(values, reference.bodyFrame);
  };
  const array = (reference: MotorCommandReference | ServoCommandReference | null, track: CommandTrack | null | undefined) => {
    const values = reference?.enabled && track?.sample(time, freshnessTime);
    if (!values || !reference) return null;
    const count = reference.count ? values[reference.fields.length] : reference.fields.length;
    if (!Number.isInteger(count) || count < 0 || count > Math.min(16, reference.fields.length)) return null;
    return { values: values.slice(0, count), raw: values };
  };
  const motor = array(config.motors, data?.motors);
  const servo = array(config.servos, data?.servos);
  let motors: ActuationFrame['motors'] = null;
  if (motor && config.motors) {
    const code = config.motors.unitField ? motor.raw[config.motors.fields.length + (config.motors.count ? 1 : 0)] : config.motors.unit === 'rpm' ? 1 : 0;
    if ((code === 0 || code === 1) && motor.values.every(value => value >= 0 && (code === 1 || value <= 1))) {
      motors = { values: motor.values, unit: code === 1 ? 'rpm' : 'normalized' };
    }
  }
  return { thrust: vector(config.thrust, data?.thrust), torque: vector(config.torque, data?.torque), motors,
    servos: servo?.values.map(value => config.servos?.unit === 'deg' ? value * Math.PI / 180 : value) ?? null };
}
