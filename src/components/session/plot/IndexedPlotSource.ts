import type { PlotAxisRange } from '../../../models/plot';
import type { SessionPlotQueryResponse } from '../../../models/session';
import { LatestRequestQueue } from '../../../services/LatestRequestQueue';
import { querySessionPlotData } from '../../../services/SessionBridge';
import { indexedPlotTargetPoints, reuseIndexedResponse } from '../indexedPlotData';

export interface IndexedQueryState {
  response: SessionPlotQueryResponse | null;
  loading: boolean;
  error: string | null;
}

/** Reads the latest viewport continuously, with one native query in flight. */
export class IndexedPlotSource {
  private queue = new LatestRequestQueue(querySessionPlotData);
  private source: string | undefined;
  private response: SessionPlotQueryResponse | null = null;
  private loading = false;
  private publish: (state: IndexedQueryState) => void;

  constructor(publish: (state: IndexedQueryState) => void) {
    this.publish = publish;
  }

  hasKeys(keys: string[]): boolean {
    return !!this.response && keys.every(key => this.response!.series.some(series => series.channelKey === key));
  }

  cancel(clear = false): void {
    this.queue.cancel();
    this.loading = false;
    if (clear) this.response = null;
  }

  query(
    sessionId: string, keys: string[], width: number, range: PlotAxisRange | null,
    receive: (response: SessionPlotQueryResponse, latest: boolean) => void,
  ): void {
    const source = JSON.stringify([sessionId, keys]);
    if (source !== this.source) {
      this.cancel(true);
      this.source = source;
    }
    const cached = reuseIndexedResponse(this.response, keys, range);
    if (cached) {
      this.queue.cancel();
      this.loading = false;
      receive(cached, true);
      this.publish({ response: cached, loading: false, error: null });
      return;
    }
    if (!this.loading) {
      this.loading = true;
      this.publish({ response: this.response, loading: true, error: null });
    }
    this.queue.request({
      sessionId, channelKeys: keys,
      startTimeUs: range ? Math.max(0, Math.floor(range.min * 1_000_000)) : undefined,
      endTimeUs: range ? Math.max(0, Math.ceil(range.max * 1_000_000)) : undefined,
      targetPointsPerSeries: indexedPlotTargetPoints(width),
    }, (result, latest) => {
      this.loading = !latest;
      if (result.data) {
        this.response = result.data;
        receive(result.data, latest);
      }
      this.publish({ response: this.response, loading: this.loading, error: result.error ?? null });
    });
  }
}
