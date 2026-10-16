import type { PlotAxisRange } from '../../../models/plot';
import type { SessionPlotQueryResponse } from '../../../models/session';
import { querySessionPlotData } from '../../../services/SessionBridge';
import { indexedPlotTargetPoints } from '../indexedPlotData';
import { INDEXED_PLOT_QUERY_DEBOUNCE_MS } from './constants';

export interface IndexedQueryState {
  response: SessionPlotQueryResponse | null;
  loading: boolean;
  error: string | null;
}

/** Owns query debounce and invalidation independently of React and uPlot. */
export class IndexedPlotSource {
  private sequence = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private response: SessionPlotQueryResponse | null = null;
  private publish: (state: IndexedQueryState) => void;

  constructor(publish: (state: IndexedQueryState) => void) {
    this.publish = publish;
  }

  hasKeys(keys: string[]): boolean {
    return !!this.response && keys.every(key => this.response!.series.some(series => series.channelKey === key));
  }

  cancel(clear = false): void {
    this.sequence++;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (clear) this.response = null;
  }

  query(
    sessionId: string, keys: string[], width: number, range: PlotAxisRange | null,
    receive: (response: SessionPlotQueryResponse) => void, debounce = false,
  ): void {
    this.cancel();
    const sequence = this.sequence;
    const run = async () => {
      this.timer = undefined;
      this.publish({ response: this.response, loading: true, error: null });
      try {
        const response = await querySessionPlotData({
          sessionId, channelKeys: keys,
          startTimeUs: range ? Math.max(0, Math.floor(range.min * 1_000_000)) : undefined,
          endTimeUs: range ? Math.max(0, Math.ceil(range.max * 1_000_000)) : undefined,
          targetPointsPerSeries: indexedPlotTargetPoints(width),
        });
        if (sequence !== this.sequence) return;
        this.response = response;
        receive(response);
        this.publish({ response, loading: false, error: null });
      } catch (error) {
        if (sequence !== this.sequence) return;
        this.publish({
          response: this.response,
          loading: false,
          error: String(error instanceof Error ? error.message : error),
        });
      }
    };
    if (debounce) this.timer = setTimeout(() => void run(), INDEXED_PLOT_QUERY_DEBOUNCE_MS);
    else void run();
  }
}
