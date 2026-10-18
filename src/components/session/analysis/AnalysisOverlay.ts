import type uPlot from 'uplot';
import type { PlotAxisRange } from '../../../models/plot';
import type { SessionAnalysis } from './SessionAnalysis';
import './AnalysisOverlay.css';

type MarkerKind = 'time' | 'a' | 'b';

interface Options {
  analysis: SessionAnalysis;
  state: () => { customX: boolean; measuring: boolean; interval: PlotAxisRange | null };
  select: (range: PlotAxisRange) => void;
  reveal: (time: number) => void;
}

/** DOM markers track the clock without rebuilding curve arrays or rerendering the chart. */
export class AnalysisOverlay {
  private root = document.createElement('div');
  private shade = document.createElement('div');
  private time = this.marker('Time cursor', 'T');
  private a = this.marker('Interval start', 'A');
  private b = this.marker('Interval end', 'B');
  private reveal = document.createElement('button');
  private drag: { kind: MarkerKind | 'select' | 'click'; x: number; y: number; anchor: number; grabOffset: number; moved: boolean; previous: PlotAxisRange | null } | null = null;
  private preview: PlotAxisRange | null = null;
  private unsubscribes: (() => void)[];
  private plot: uPlot;
  private options: Options;

  constructor(plot: uPlot, options: Options) {
    this.plot = plot; this.options = options;
    this.root.className = 'absolute inset-0 pointer-events-none overflow-hidden';
    this.root.style.zIndex = '12';
    this.shade.className = 'absolute inset-y-0 bg-emerald-500/10';
    this.reveal.type = 'button'; this.reveal.textContent = 'Go to time cursor'; this.reveal.setAttribute('aria-label', 'Go to time cursor');
    this.reveal.className = 'pointer-events-auto absolute right-2 bottom-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-emerald-400';
    this.reveal.onclick = () => { const time = options.analysis.playback.getSnapshot().timeSeconds; if (time !== null) options.reveal(time); };
    this.root.append(this.shade, this.time.line, this.a.line, this.b.line, this.reveal);
    plot.over.append(this.root);
    this.bindMarker(this.time.button, 'time'); this.bindMarker(this.a.button, 'a'); this.bindMarker(this.b.button, 'b');
    plot.over.addEventListener('mousedown', this.down, true);
    window.addEventListener('mousemove', this.move); window.addEventListener('mouseup', this.up);
    this.unsubscribes = [options.analysis.subscribe(this.refresh), options.analysis.playback.subscribe(this.refresh)];
    this.refresh();
  }

  private marker(label: string, text: string) {
    const line = document.createElement('div'), button = document.createElement('button');
    const stroke = document.createElement('span'), tag = document.createElement('span');
    line.className = 'plot-analysis-marker'; line.dataset.marker = text;
    button.type = 'button'; button.setAttribute('aria-label', label); button.title = `${label}: drag or use arrow keys`;
    button.dataset.analysisHandle = text;
    stroke.className = 'plot-analysis-marker-stroke'; stroke.setAttribute('aria-hidden', 'true');
    tag.className = 'plot-analysis-marker-tag'; tag.textContent = text;
    button.append(stroke, tag); line.append(button); return { line, button, tag };
  }

  private markers() {
    return [{ kind: 'time' as const, ...this.time }, { kind: 'a' as const, ...this.a }, { kind: 'b' as const, ...this.b }];
  }

  private markerValue(kind: MarkerKind): number | null {
    const interval = this.interval();
    return kind === 'time' ? this.options.analysis.playback.getSnapshot().timeSeconds : kind === 'a' ? interval?.min ?? null : interval?.max ?? null;
  }

  private value(clientX: number) {
    const rect = this.plot.over.getBoundingClientRect();
    return this.plot.posToVal(Math.min(rect.width, Math.max(0, clientX - rect.left)), 'x');
  }
  private interval() {
    return this.preview ?? (this.options.analysis.getSnapshot().linked ? this.options.analysis.getSnapshot().interval : this.options.state().interval);
  }
  private bindMarker(button: HTMLButtonElement, kind: MarkerKind) {
    button.onmousedown = event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      const rect = this.plot.over.getBoundingClientRect();
      let selected = kind;
      if (!(event.target as HTMLElement).closest('.plot-analysis-marker-tag')) {
        let distance = Infinity;
        for (const marker of this.markers()) {
          const value = this.markerValue(marker.kind);
          if (marker.line.style.display === 'none' || value === null) continue;
          const delta = Math.abs(rect.left + this.plot.valToPos(value, 'x') - event.clientX);
          if (delta < distance || (delta === distance && marker.kind === kind)) { distance = delta; selected = marker.kind; }
        }
      }
      const anchor = this.markerValue(selected);
      if (anchor === null) return;
      this.markers().find(marker => marker.kind === selected)!.button.focus({ preventScroll: true });
      const grabOffset = event.clientX - rect.left - this.plot.valToPos(anchor, 'x');
      this.drag = { kind: selected, x: event.clientX, y: event.clientY, anchor, grabOffset, moved: false, previous: this.interval() };
      const playback = this.options.analysis.playback;
      if (selected === 'time' && (playback.getSnapshot().playing || playback.getSnapshot().followLive)) playback.pause();
      this.refresh();
    };
    button.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault(); event.stopPropagation();
      const current = this.markerValue(kind);
      if (current == null) return;
      const span = (this.plot.scales.x.max ?? 1) - (this.plot.scales.x.min ?? 0);
      this.change(kind, current + span / Math.max(1, this.plot.over.clientWidth) * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowLeft' ? -1 : 1));
      this.finish();
    };
  }
  private down = (event: MouseEvent) => {
    const state = this.options.state();
    if (event.button !== 0 || state.customX || (event.target as HTMLElement).closest('[data-analysis-handle], button')) return;
    if (!state.measuring && !this.options.analysis.getSnapshot().linked) return;
    if (state.measuring) { event.preventDefault(); event.stopImmediatePropagation(); }
    this.drag = { kind: state.measuring ? 'select' : 'click', x: event.clientX, y: event.clientY, anchor: this.value(event.clientX), grabOffset: 0, moved: false, previous: this.interval() };
  };
  private change(kind: MarkerKind, value: number) {
    if (!Number.isFinite(value)) return;
    if (kind === 'time') this.options.analysis.seek(value, false);
    else {
      const interval = this.interval();
      if (!interval) return;
      const next = kind === 'a' ? { min: Math.min(value, interval.max - 1e-9), max: interval.max }
        : { min: interval.min, max: Math.max(value, interval.min + 1e-9) };
      this.preview = next;
      if (this.options.analysis.getSnapshot().linked) this.options.analysis.setInterval(next, false);
    }
    this.refresh();
  }
  private move = (event: MouseEvent) => {
    const drag = this.drag;
    if (!drag) return;
    drag.moved ||= Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 5;
    if (drag.kind === 'click') return;
    const value = this.value(event.clientX - drag.grabOffset);
    if (drag.kind === 'select') {
      this.preview = { min: Math.min(drag.anchor, value), max: Math.max(drag.anchor, value) };
      if (this.options.analysis.getSnapshot().linked) this.options.analysis.setInterval(this.preview, false);
      this.refresh();
    } else this.change(drag.kind, value);
  };
  private finish() {
    if (this.preview && this.preview.min < this.preview.max) this.options.select(this.preview);
    this.preview = null;
    if (this.options.analysis.getSnapshot().linked) this.options.analysis.commit();
    this.refresh();
  }
  private up = (event: MouseEvent) => {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.kind === 'click' && !drag.moved) this.options.analysis.seek(this.value(event.clientX));
    else if (drag.kind !== 'click') this.finish();
  };

  refresh = (): void => {
    const state = this.options.state(), linked = this.options.analysis.getSnapshot().linked;
    if (this.drag?.kind === 'select' && !state.measuring) {
      const previous = this.drag.previous;
      this.drag = null; this.preview = null;
      if (linked) this.options.analysis.setInterval(previous, false);
    }
    this.root.style.display = state.customX ? 'none' : '';
    if (state.customX) return;
    const interval = this.interval(), time = linked ? this.options.analysis.playback.getSnapshot().timeSeconds : null;
    const width = this.plot.over.clientWidth;
    const legend = this.plot.over.closest('[data-plot-chart-id]')?.querySelector<HTMLElement>('[data-plot-legend]');
    const handleTop = legend ? Math.max(0, legend.getBoundingClientRect().bottom - this.plot.over.getBoundingClientRect().top + 4) : 0;
    const place = (line: HTMLElement, value: number | null) => {
      const x = value === null ? NaN : this.plot.valToPos(value, 'x');
      line.style.display = Number.isFinite(x) && x >= 0 && x <= width ? '' : 'none';
      line.style.left = `${x}px`;
      return line.style.display !== 'none';
    };
    const visible = place(this.time.line, time);
    this.reveal.hidden = time === null || visible;
    place(this.a.line, interval?.min ?? null); place(this.b.line, interval?.max ?? null);
    const tags: { x: number; row: number }[] = [];
    for (const marker of this.markers()) {
      marker.button.dataset.dragging = String(this.drag?.kind === marker.kind);
      if (marker.line.style.display === 'none') continue;
      const x = parseFloat(marker.line.style.left);
      const tagX = Math.max(14, Math.min(width - 14, x));
      let row = 0;
      while (tags.some(tag => tag.row === row && Math.abs(tag.x - tagX) < 32)) row++;
      tags.push({ x: tagX, row });
      marker.tag.style.marginLeft = `${tagX - x}px`;
      marker.tag.style.top = `${handleTop + row * 26}px`;
    }
    this.shade.hidden = !interval;
    if (interval) {
      const a = Math.max(0, Math.min(width, this.plot.valToPos(interval.min, 'x')));
      const b = Math.max(0, Math.min(width, this.plot.valToPos(interval.max, 'x')));
      this.shade.style.left = `${a}px`; this.shade.style.width = `${Math.max(0, b - a)}px`;
    }
    this.plot.over.style.cursor = state.measuring ? 'crosshair' : '';
  };

  dispose() {
    this.unsubscribes.forEach(unsubscribe => unsubscribe()); this.root.remove();
    this.plot.over.removeEventListener('mousedown', this.down, true);
    window.removeEventListener('mousemove', this.move); window.removeEventListener('mouseup', this.up);
    this.plot.over.style.cursor = '';
  }
}
