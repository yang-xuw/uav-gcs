import { Pause, Play, Radio, RotateCcw } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { SessionAnalysis } from './SessionAnalysis';

export default function LinkedTimeline({ analysis }: { analysis: SessionAnalysis }) {
  const state = useSyncExternalStore(analysis.playback.subscribe, analysis.playback.getSnapshot);
  const range = analysis.range;
  const active = state.playing || state.followLive;
  return <div className="flex shrink-0 items-center gap-2 border-t border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-400">
    <button type="button" disabled={!range} aria-label={active ? 'Pause linked playback' : 'Play linked playback'}
      onClick={() => active ? analysis.playback.pause() : analysis.playback.play()} className="rounded p-1 hover:bg-slate-800 disabled:opacity-40">
      {active ? <Pause size={15} /> : <Play size={15} />}
    </button>
    <button type="button" disabled={!range} aria-label="Linked playback start" className="rounded p-1 hover:bg-slate-800 disabled:opacity-40"
      onClick={() => analysis.seek(range!.min)}><RotateCcw size={14} /></button>
    <input type="range" aria-label="Linked playback time" min={range?.min ?? 0} max={range?.max ?? 1} step="any"
      value={state.timeSeconds ?? range?.min ?? 0} disabled={!range || range.min === range.max} className="min-w-12 flex-1 accent-emerald-500"
      onChange={event => analysis.seek(Number(event.target.value), false)} onPointerUp={analysis.commit} onPointerCancel={analysis.commit}
      onKeyUp={analysis.commit} onBlur={analysis.commit} />
    <span className="font-mono tabular-nums">t = {(state.timeSeconds ?? 0).toFixed(3)} s</span>
    <select aria-label="Linked playback speed" className="h-7 rounded border border-slate-700 bg-slate-950 px-1" value={state.speed}
      onChange={event => analysis.playback.setSpeed(Number(event.target.value))}>
      {[...new Set([0.25, 0.5, 1, 2, 4, 8, state.speed])].sort((a, b) => a - b).map(speed => <option key={speed} value={speed}>{speed}×</option>)}
    </select>
    {analysis.live && <button type="button" aria-pressed={state.followLive} onClick={() => analysis.playback.follow()}
      className={`flex items-center gap-1 rounded px-2 py-1 ${state.followLive ? 'bg-emerald-500/15 text-emerald-400' : 'hover:bg-slate-800'}`}><Radio size={13} />Live</button>}
  </div>;
}
