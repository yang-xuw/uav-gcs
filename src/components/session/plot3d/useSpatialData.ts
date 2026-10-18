import { useEffect, useMemo } from 'react';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotMessageOption, TimelineMode } from '../../../models/plot';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';
import { attitudeKeys, completeKeys, positionKeys } from './config';
import { cachedSpatialData, cacheSpatialData, SpatialDataBuilder } from './data';
import { fromSamples, type ScalarSeries } from './frames';

interface Input {
  sessionId: string;
  generation: number;
  clearEpoch: number;
  config: SpatialPlotConfig;
  messageOptions: PlotMessageOption[];
  sampleMap: ChannelSampleMap;
  sourceReady: boolean;
  timelineMode: TimelineMode;
  sessionStartedAtMs: number;
}

export function useSpatialData(input: Input) {
  const { config, sampleMap, sourceReady, timelineMode, sessionStartedAtMs } = input;
  const bindings = useMemo(() => ({ position: config.position, attitude: config.attitude }), [config.position, config.attitude]);
  const keys = useMemo(() => completeKeys(bindings), [bindings]);
  const source = JSON.stringify([input.sessionId, input.generation, input.clearEpoch, positionKeys(bindings.position),
    attitudeKeys(bindings.attitude), bindings.attitude?.kind, sessionStartedAtMs, timelineMode]);
  const quaternion = bindings.attitude?.kind === 'quaternion';
  const builder = useMemo(() => new SpatialDataBuilder(source, quaternion), [source, quaternion]);
  const available = useMemo(() => new Set(input.messageOptions.flatMap(message => message.fields.map(field => field.channelKey))), [input.messageOptions]);
  const missing = keys.filter(key => !available.has(key));
  const error = missing.length ? `Selected fields are unavailable: ${missing.join(', ')}` : null;
  const cached = timelineMode === 'source-relative' ? cachedSpatialData(bindings, sampleMap, source) : null;
  const sourceSamples = useMemo(() => keys.map(key => sampleMap[key]), [keys, sampleMap]);
  const offset = timelineMode === 'source-relative' ? 0 : sessionStartedAtMs;
  const data = useMemo(() => {
    if (!sourceReady || error || !keys.length) return null;
    if (cached) return cached;
    const sources = new Map<string, ScalarSeries>();
    keys.forEach((key, index) => { if (sourceSamples[index]) sources.set(key, fromSamples(sourceSamples[index], offset)); });
    return builder.update(bindings, sources);
  }, [builder, bindings, keys, sourceSamples, sourceReady, error, cached, offset]);

  useEffect(() => {
    if (data && sourceReady && timelineMode === 'source-relative') cacheSpatialData(bindings, sampleMap, source, data);
  }, [bindings, data, sourceReady, sampleMap, source, timelineMode]);

  return { data, error, configured: keys.length > 0 };
}
