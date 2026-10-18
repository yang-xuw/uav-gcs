import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { DerivedDataRunner } from '@src/components/session/analysis/DerivedDataRunner';
import { DerivedEngine } from '@src/components/session/analysis/derivedEngine';
import type { AnalysisRequest } from '@src/components/session/analysis/analysis.worker';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import type { DerivedChannel } from '@src/models/plot';

class WorkerMock {
  static instances: WorkerMock[] = [];
  engine = new DerivedEngine();
  requests: Extract<AnalysisRequest, { kind: 'derive' }>[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  terminate = vi.fn();
  constructor() { WorkerMock.instances.push(this); }
  postMessage(request: Extract<AnalysisRequest, { kind: 'derive' }>) { this.requests.push(request); }
  complete() {
    const request = this.requests.at(-1)!;
    this.onmessage?.({ data: { id: request.id, results: this.engine.run(request.definitions, request.patches) } });
  }
}
const definition: DerivedChannel = { id: 'd', name: 'Double', unit: '', expression: 'A*2', interpolation: 'linear', inputs: [{ alias: 'A', channelKey: 'raw' }] };
const source = (start: number, count: number) => Array.from({ length: count }, (_, i) => ({ sessionId: 's', channelKey: 'raw', timestampMs: (start + i) * 10, value: start + i }));
afterEach(() => { vi.unstubAllGlobals(); WorkerMock.instances = []; });

it('transfers only appended samples, ignores obsolete formulas, and releases its worker', async () => {
  vi.stubGlobal('Worker', WorkerMock);
  const runner = new DerivedDataRunner('s'), initial = ChannelSampleBuffer.from(source(0, 100));
  runner.update({ definitions: [definition], samples: { raw: initial } });
  await waitFor(() => expect(WorkerMock.instances[0]?.requests).toHaveLength(1));
  const worker = WorkerMock.instances[0]; worker.complete();
  await waitFor(() => expect(runner.getSnapshot().samples['$derived/d']?.length).toBe(100));
  const appended = initial.append(source(100, 10));
  runner.update({ definitions: [definition], samples: { raw: appended } });
  await waitFor(() => expect(worker.requests).toHaveLength(2));
  expect(worker.requests[1].patches[0].start).toBe(100);
  expect(worker.requests[1].patches[0].numbers.length).toBe(20);
  const changed = { ...definition, expression: 'A*3' };
  runner.update({ definitions: [changed], samples: { raw: appended } });
  expect(runner.getSnapshot().samples['$derived/d']).toBeUndefined();
  worker.complete();
  await waitFor(() => expect(worker.requests).toHaveLength(3));
  expect(runner.getSnapshot().samples['$derived/d']).toBeUndefined();
  expect(worker.requests[2].patches).toEqual([]);
  worker.complete();
  await waitFor(() => expect(runner.getSnapshot().samples['$derived/d']?.at(-1)?.value).toBe(327));
  expect(initial.length).toBe(100); expect(initial.at(-1)?.value).toBe(99);
  runner.stop(); expect(worker.terminate).toHaveBeenCalledOnce();
});
