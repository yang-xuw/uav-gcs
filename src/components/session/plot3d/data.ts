import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange } from '../../../models/plot';
import type { SpatialBindings } from '../../../models/spatialPlot';
import { attitudeKeys, positionKeys } from './config';
import { FrameTrackBuilder, type FrameTrack, type ScalarSeries } from './frames';
import type { ActuationData } from './actuation/data';
import type { DesiredPoseData } from './desired/data';

export interface SpatialData {
  position: FrameTrack | null;
  attitude: FrameTrack | null;
  range: PlotAxisRange | null;
  revision: string;
  actuation?: ActuationData | null;
  desired?: DesiredPoseData | null;
}

export class SpatialDataBuilder {
  private position = new FrameTrackBuilder(3);
  private attitude: FrameTrackBuilder;
  private source: string;

  constructor(source: string, quaternion: boolean) { this.source = source; this.attitude = new FrameTrackBuilder(quaternion ? 4 : 3); }

  update(config: SpatialBindings, sources: Map<string, ScalarSeries>): SpatialData {
    const build = (builder: FrameTrackBuilder, keys: string[]) => {
      if (!keys.length || keys.some(key => !key || !sources.has(key))) return null;
      return builder.update(keys.map(key => sources.get(key)!));
    };
    const position = build(this.position, positionKeys(config.position));
    const attitude = build(this.attitude, attitudeKeys(config.attitude));
    const tracks = [position, attitude].filter((track): track is FrameTrack => Boolean(track?.length));
    const range = tracks.length ? {
      min: Math.min(...tracks.map(track => track.time(0)!)),
      max: Math.max(...tracks.map(track => track.time(track.length - 1)!)),
    } : null;
    return { position, attitude, range, revision: [this.source, position?.generation, position?.length, attitude?.generation, attitude?.length].join(':') };
  }
}

interface CachedData { source: string; data: SpatialData; }
// File-derived frames live while both the chart bindings and source samples live.
// Deleting a chart/session releases these weak keys; playback/camera edits reuse them.
const fileCache = new WeakMap<object, WeakMap<object, WeakMap<ChannelSampleMap, CachedData>>>();

function cacheFor(config: SpatialBindings): WeakMap<ChannelSampleMap, CachedData> | null {
  const first = config.position ?? config.attitude;
  const second = config.attitude ?? config.position;
  if (!first || !second) return null;
  let bySecond = fileCache.get(first);
  if (!bySecond) { bySecond = new WeakMap(); fileCache.set(first, bySecond); }
  let bySamples = bySecond.get(second);
  if (!bySamples) { bySamples = new WeakMap(); bySecond.set(second, bySamples); }
  return bySamples;
}

export function cachedSpatialData(config: SpatialBindings, samples: ChannelSampleMap, source: string): SpatialData | null {
  const cached = cacheFor(config)?.get(samples);
  return cached?.source === source ? cached.data : null;
}

export function cacheSpatialData(config: SpatialBindings, samples: ChannelSampleMap, source: string, data: SpatialData): void {
  cacheFor(config)?.set(samples, { source, data });
}
