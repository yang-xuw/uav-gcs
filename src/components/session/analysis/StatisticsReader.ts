import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotAxisRange } from '../../../models/plot';
import { LatestRequestQueue, type RequestResult } from '../../../services/LatestRequestQueue';
import { orderedSamples } from '../plot/sampleWindow';
import type { SeriesStatistics } from './statistics';
import { packSamples, sampleBounds } from './workerTransfer';

interface Request { keys: string[]; samples: ChannelSampleMap; range: PlotAxisRange; offsetMs: number }
export interface StatisticsResult { range: PlotAxisRange; rows: (SeriesStatistics & { key: string })[] }

export class StatisticsReader {
  private worker: Worker | null = null;
  private epoch = 0;
  private reject: ((reason: Error) => void) | null = null;
  private queue = new LatestRequestQueue<Request, StatisticsResult>(request => this.read(request));
  request(request: Request, receive: (result: RequestResult<StatisticsResult>, latest: boolean) => void) { this.queue.request(request, receive); }
  private async read(request: Request): Promise<StatisticsResult> {
    const epoch = this.epoch;
    const min = request.range.min * 1000 + request.offsetMs, max = request.range.max * 1000 + request.offsetMs;
    const series: { key: string; numbers: Float64Array }[] = [];
    for (const key of request.keys) {
      const source = orderedSamples(request.samples[key] ?? []);
      const [start, end] = sampleBounds(source, min, max);
      series.push({ key, numbers: await packSamples(source, start, end, () => epoch !== this.epoch) });
    }
    if (epoch !== this.epoch) throw new Error('Analysis cancelled');
    this.worker ??= new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      this.reject = reject;
      worker.onmessage = event => {
        this.reject = null;
        if (event.data.error) reject(new Error(event.data.error));
        else resolve({ range: request.range, rows: event.data.statistics });
      };
      worker.onerror = event => { this.reject = null; reject(new Error(event.message || 'Statistics worker failed')); };
      worker.postMessage({ id: 0, kind: 'statistics', series, min, max }, series.map(item => item.numbers.buffer as ArrayBuffer));
    });
  }
  dispose() {
    this.epoch++; this.queue.cancel(); this.worker?.terminate(); this.worker = null;
    this.reject?.(new Error('Analysis cancelled')); this.reject = null;
  }
}
