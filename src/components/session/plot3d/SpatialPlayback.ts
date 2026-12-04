import type { PlotAxisRange } from '../../../models/plot';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';

export type PlaybackState = Pick<SpatialPlotConfig, 'timeSeconds' | 'speed' | 'followLive'> & { playing: boolean };
export interface PlaybackClock {
  now: () => number;
  request: (callback: (time: number) => void) => number;
  cancel: (id: number) => void;
}
const browserClock: PlaybackClock = {
  now: () => performance.now(), request: callback => requestAnimationFrame(callback), cancel: id => cancelAnimationFrame(id),
};

/** Elapsed-time playback. Rendering runs every frame; React only observes the small timeline. */
export class SpatialPlayback {
  private state: PlaybackState = { timeSeconds: null, speed: 1, followLive: false, playing: false };
  private range: PlotAxisRange | null = null;
  private source = '';
  private initialized = false;
  private live = false;
  private frame: number | null = null;
  private lastTick = 0;
  private listeners = new Set<() => void>();
  private clock: PlaybackClock;
  private render: (time: number, followLive: boolean) => void = () => {};
  private save: (state: PlaybackState) => void = () => {};

  constructor(clock = browserClock) { this.clock = clock; }

  getSnapshot = (): PlaybackState => this.state;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  setCallbacks(render: typeof this.render, save: typeof this.save): void { this.render = render; this.save = save; }

  sync(source: string, range: PlotAxisRange | null, config: Pick<SpatialPlotConfig, 'timeSeconds' | 'speed' | 'followLive'>, live: boolean,
    applyPosition = false): void {
    const changed = source !== this.source;
    if (changed) { this.stopFrame(); this.initialized = false; }
    this.source = source; this.range = range; this.live = live;
    if (!range) {
      this.stopFrame(); this.initialized = false;
      this.state = { timeSeconds: null, speed: config.speed, followLive: live && config.followLive, playing: false };
    } else if (!this.initialized || applyPosition) {
      this.stopFrame();
      const followLive = live && config.followLive;
      this.state = { timeSeconds: followLive ? range.max : this.clamp(config.timeSeconds ?? range.min),
        speed: config.speed, followLive, playing: false };
      this.initialized = true;
    } else {
      this.state = { ...this.state, speed: config.speed,
        timeSeconds: this.state.followLive ? range.max : this.clamp(this.state.timeSeconds ?? range.min) };
    }
    this.emit(false);
  }

  private clamp(time: number): number { return this.range ? Math.min(this.range.max, Math.max(this.range.min, time)) : time; }
  private emit(commit: boolean): void {
    if (this.state.timeSeconds !== null) this.render(this.state.timeSeconds, this.state.followLive);
    this.listeners.forEach(listener => listener());
    if (commit) this.save(this.state);
  }
  private stopFrame(): void { if (this.frame !== null) this.clock.cancel(this.frame); this.frame = null; }

  play(): void {
    if (!this.range || this.range.max <= this.range.min) return;
    this.stopFrame();
    const time = this.state.timeSeconds ?? this.range.min;
    this.state = { ...this.state, playing: true, followLive: false, timeSeconds: time >= this.range.max ? this.range.min : time };
    this.lastTick = this.clock.now(); this.frame = this.clock.request(this.tick); this.emit(true);
  }
  pause(): void {
    this.stopFrame(); this.state = { ...this.state, playing: false, followLive: false }; this.emit(true);
  }
  seek(time: number): void {
    if (!this.range || !Number.isFinite(time)) return;
    this.stopFrame(); this.state = { ...this.state, playing: false, followLive: false, timeSeconds: this.clamp(time) }; this.emit(false);
  }
  commit(): void { this.save(this.state); }
  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed < 0.1 || speed > 16) return;
    // Account for elapsed time at the old speed before changing it.
    if (this.state.playing) { this.stopFrame(); this.tick(this.clock.now()); }
    this.state = { ...this.state, speed }; this.emit(true);
  }
  follow(): void {
    if (!this.live || !this.range) return;
    this.stopFrame(); this.state = { ...this.state, timeSeconds: this.range.max, playing: false, followLive: true }; this.emit(true);
  }
  private tick = (now: number): void => {
    this.frame = null;
    if (!this.state.playing || !this.range) return;
    const time = (this.state.timeSeconds ?? this.range.min) + Math.max(0, now - this.lastTick) / 1000 * this.state.speed;
    this.lastTick = now;
    const ended = time >= this.range.max;
    this.state = { ...this.state, timeSeconds: this.clamp(time), playing: !ended, followLive: ended && this.live };
    if (!ended) this.frame = this.clock.request(this.tick);
    this.emit(ended);
  };
  dispose(): void { this.stopFrame(); this.state = { ...this.state, playing: false }; this.listeners.clear(); }
}
