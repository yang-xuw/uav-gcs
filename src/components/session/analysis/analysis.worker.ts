import type { DerivedChannel } from '../../../models/plot';
import { DerivedEngine, type SourcePatch } from './derivedEngine';
import { calculateStatistics } from './statistics';

export type AnalysisRequest =
  | { id: number; kind: 'derive'; definitions: DerivedChannel[]; patches: SourcePatch[] }
  | { id: number; kind: 'statistics'; series: { key: string; numbers: Float64Array }[]; min: number; max: number };

const engine = new DerivedEngine();
self.onmessage = (event: MessageEvent<AnalysisRequest>) => {
  const request = event.data;
  try {
    if (request.kind === 'derive') {
      const results = engine.run(request.definitions, request.patches);
      self.postMessage({ id: request.id, results }, { transfer: results.map(result => result.numbers.buffer as ArrayBuffer) });
    } else {
      self.postMessage({ id: request.id, statistics: request.series.map(series => ({ key: series.key,
        ...calculateStatistics(series.numbers, request.min, request.max) })) });
    }
  } catch (error) { self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
};
