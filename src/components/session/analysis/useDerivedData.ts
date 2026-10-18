import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { DerivedChannel, PlotMessageOption } from '../../../models/plot';
import { derivedKey } from './derivedEngine';
import { DerivedDataRunner } from './DerivedDataRunner';

export const EMPTY_DERIVED_CHANNELS: DerivedChannel[] = [];

export function useDerivedData(sessionId: string, sourceKey: string, definitions: DerivedChannel[], samples: ChannelSampleMap) {
  const runner = useMemo(() => new DerivedDataRunner(sessionId, sourceKey), [sessionId, sourceKey]);
  const state = useSyncExternalStore(runner.subscribe, runner.getSnapshot);
  useEffect(() => () => runner.stop(), [runner]);
  useEffect(() => { runner.update({ definitions, samples }); }, [runner, definitions, samples]);
  const sampleMap = useMemo(() => definitions.length ? { ...samples, ...state.samples } : samples, [definitions.length, samples, state.samples]);
  const message = useMemo<PlotMessageOption>(() => ({ messageName: '$derived', displayName: 'Calculated curves',
    fields: definitions.map(definition => ({ channelKey: derivedKey(definition.id), fieldKey: definition.id, displayName: definition.name, unit: definition.unit })) }), [definitions]);
  return { ...state, sampleMap, message };
}
