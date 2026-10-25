import { useEffect, useMemo } from 'react';
import type { ChannelSampleMap } from '../../../../data/ChannelSampleBuffer';
import type { SpatialActuationConfig } from '../../../../models/spatialActuation';
import { fromSamples } from '../frames';
import { actuationBindingKey, actuationKeys } from './config';
import { ActuationDataBuilder, type ActuationData } from './data';

const fileCache = new WeakMap<SpatialActuationConfig, WeakMap<ChannelSampleMap, { source: string; data: ActuationData }>>();

export function useActuationData(config: SpatialActuationConfig | undefined, samples: ChannelSampleMap, source: string, offset: number, ready: boolean, file = false) {
  const bindingKey = actuationBindingKey(config);
  // Tuple cursors belong to one source and binding set, even when buffers have identical values.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const builder = useMemo(() => new ActuationDataBuilder(), [source, bindingKey]);
  const cached = file && config ? fileCache.get(config)?.get(samples) : undefined;
  const data = useMemo(() => {
    if (!config || !ready) return null;
    if (cached?.source === source) return cached.data;
    const sources = new Map(actuationKeys(config).flatMap(key => samples[key] ? [[key, fromSamples(samples[key], offset)] as const] : []));
    return builder.update(config, sources);
  }, [builder, config, samples, offset, ready, cached, source]);
  useEffect(() => {
    if (!file || !config || !data || !ready) return;
    let bySamples = fileCache.get(config);
    if (!bySamples) { bySamples = new WeakMap(); fileCache.set(config, bySamples); }
    bySamples.set(samples, { source, data });
  }, [file, config, samples, source, data, ready]);
  return data;
}
