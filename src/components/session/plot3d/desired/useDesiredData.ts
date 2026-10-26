import { useEffect, useMemo } from 'react';
import type { ChannelSampleMap } from '../../../../data/ChannelSampleBuffer';
import type { DesiredPoseReferences } from '../../../../models/spatialPlot';
import { fromSamples, type ScalarSeries } from '../frames';
import { desiredBindingKey, desiredReferenceKeys } from './config';
import { DesiredDataBuilder, type DesiredPoseData } from './data';

const fileCache = new WeakMap<DesiredPoseReferences, WeakMap<ChannelSampleMap, { scope: string; data: DesiredPoseData }>>();
export function useDesiredData(config: DesiredPoseReferences | undefined, samples: ChannelSampleMap, scope: string, offset: number, ready: boolean, file: boolean) {
  const key = `${scope}:${desiredBindingKey(config)}`;
  const builder = useMemo(() => new DesiredDataBuilder(config), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = useMemo(() => [...new Set([...desiredReferenceKeys(config?.position), ...desiredReferenceKeys(config?.attitude)])], [config]);
  const cached = file && config ? fileCache.get(config)?.get(samples) : undefined;
  const data = useMemo(() => {
    if (!ready || !keys.length) return null;
    if (cached?.scope === key) return cached.data;
    const sources = new Map<string, ScalarSeries>();
    for (const name of keys) if (samples[name]) sources.set(name, fromSamples(samples[name], offset));
    return builder.update(sources);
  }, [ready, keys, cached, key, samples, offset, builder]);
  useEffect(() => {
    if (!file || !ready || !config || !data) return;
    let entries = fileCache.get(config);
    if (!entries) { entries = new WeakMap(); fileCache.set(config, entries); }
    entries.set(samples, { scope: key, data });
  }, [file, ready, config, samples, key, data]);
  return data;
}
