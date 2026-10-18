import type { PlotAnalysisState, PlotAxisRange } from '../../../models/plot';
import { SpatialPlayback } from '../plot3d/SpatialPlayback';

export const DEFAULT_ANALYSIS: PlotAnalysisState = {
  linked: false, timeSeconds: null, speed: 1, followLive: false, interval: null,
};

/** Shared clock and interval; animation frames never rewrite the session's chart configuration. */
export class SessionAnalysis {
  readonly playback = new SpatialPlayback();
  private state: Pick<PlotAnalysisState, 'linked' | 'interval'>;
  private saved: PlotAnalysisState;
  private source = '';
  private extraRange: PlotAxisRange | null = null;
  private listeners = new Set<() => void>();
  range: PlotAxisRange | null = null;
  live = false;
  private save: (state: PlotAnalysisState) => void;

  constructor(initial: PlotAnalysisState = DEFAULT_ANALYSIS, save: (state: PlotAnalysisState) => void = () => {}) {
    this.save = save;
    this.saved = initial;
    this.state = { linked: initial.linked, interval: initial.interval };
    this.playback.setCallbacks(() => {}, () => this.commit());
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit() { this.listeners.forEach(listener => listener()); }

  sync(source: string, range: PlotAxisRange | null, live: boolean): void {
    if (this.source && this.source !== source) {
      this.saved = { ...DEFAULT_ANALYSIS, linked: this.state.linked, followLive: live };
      this.extraRange = null;
      this.state = { ...this.state, interval: null };
      this.emit();
    }
    this.source = source; this.live = live;
    this.range = this.extraRange ? { min: Math.min(range?.min ?? Infinity, this.extraRange.min), max: Math.max(range?.max ?? -Infinity, this.extraRange.max) } : range;
    this.playback.sync(source, this.range, this.saved, live);
  }

  includeRange(range: PlotAxisRange): void {
    if (this.range && range.min >= this.range.min && range.max <= this.range.max) return;
    this.extraRange = { min: Math.min(this.range?.min ?? Infinity, range.min), max: Math.max(this.range?.max ?? -Infinity, range.max) };
    this.range = this.extraRange;
    this.playback.sync(this.source, this.range, this.saved, this.live);
  }

  setLinked(linked: boolean): void {
    if (linked === this.state.linked) return;
    this.state = { ...this.state, linked };
    if (!linked) this.playback.pause();
    this.emit(); this.commit();
  }

  seek(time: number, commit = true): void {
    this.playback.seek(time);
    if (commit) this.commit();
  }

  setInterval(interval: PlotAxisRange | null, commit = true): void {
    if (interval && (!Number.isFinite(interval.min) || !Number.isFinite(interval.max) || interval.min >= interval.max)) return;
    this.state = { ...this.state, interval };
    this.emit();
    if (commit) this.commit();
  }

  capture(): PlotAnalysisState {
    const { timeSeconds, speed, followLive } = this.playback.getSnapshot();
    return { ...this.state, timeSeconds, speed, followLive };
  }

  commit = (): void => {
    this.saved = this.capture();
    this.save(this.saved);
  };

  dispose(): void { this.playback.dispose(); this.listeners.clear(); }
}
