import { Pause, Play, Radio, RotateCcw } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';
import type { SpatialData } from './data';
import { sampleAttitude, samplePosition } from './pose';
import type { SpatialPlayback } from './SpatialPlayback';
import { sampleDesired } from './desired/data';

const buttonClass = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-300 hover:bg-slate-800 disabled:opacity-35 disabled:hover:bg-transparent';

export default function SpatialTimeline({ playback, data, config, live, disabled, linked = false, startedAt = 0 }: {
  playback: SpatialPlayback; data: SpatialData | null; config: SpatialPlotConfig; live: boolean; disabled: boolean;
  linked?: boolean;
  startedAt?: number;
}) {
  const state = useSyncExternalStore(playback.subscribe, playback.getSnapshot);
  const range = data?.range;
  const time = state.timeSeconds ?? range?.min ?? 0;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live || !state.followLive || !config.desired) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [live, state.followLive, config.desired]);
  const desired = sampleDesired(config.desired, data?.desired, time, live && state.followLive ? Math.max(time, (now - startedAt) / 1000) : time);
  const available = !disabled && Boolean(range);
  const canPlay = available && range!.max > range!.min;
  const position = samplePosition(data?.position ?? null, config.position, time, live);
  const attitude = sampleAttitude(data?.attitude ?? null, config.attitude, time, live);
  const missing = [config.position && !position ? 'Position' : null, config.attitude && !attitude ? 'Attitude' : null,
    config.desired?.position && !desired.position ? 'Desired position' : null, config.desired?.attitude && !desired.attitude ? 'Desired attitude' : null].filter(Boolean);
  const modelPreview = config.actuation?.model === 'actuator' && config.actuation.geometry
    ? [config.position && !position ? 'Model at origin' : null, config.attitude && !attitude ? 'Neutral model attitude' : null].filter(Boolean) : [];
  const active = state.playing || state.followLive;
  return <div className="space-y-1.5 border-t border-slate-800 bg-slate-900 px-2 py-2">
    {!linked && <div className="flex items-center gap-2">
      <button type="button" className={buttonClass} disabled={!available || (!canPlay && !active)}
        aria-label={active ? 'Pause 3D playback' : 'Play 3D playback'} title={active ? 'Pause' : 'Play'}
        onClick={() => active ? playback.pause() : playback.play()}>
        {active ? <Pause size={15} /> : <Play size={15} />}
      </button>
      <button type="button" className={buttonClass} disabled={!available} title="Go to start" aria-label="Go to start"
        onClick={() => { playback.seek(range!.min); playback.commit(); }}><RotateCcw size={14} /></button>
      <input type="range" aria-label="3D playback time" min={range?.min ?? 0} max={range?.max ?? 1} step="any" value={time}
        disabled={!canPlay} className="h-4 min-w-12 flex-1 accent-emerald-500" aria-valuetext={`${time.toFixed(3)} seconds`}
        onChange={event => playback.seek(Number(event.target.value))}
        onPointerUp={() => playback.commit()} onPointerCancel={() => playback.commit()}
        onKeyUp={() => playback.commit()} onBlur={() => playback.commit()} />
      <select aria-label="3D playback speed" value={state.speed} onChange={event => playback.setSpeed(Number(event.target.value))}
        className="h-7 rounded border border-slate-700 bg-slate-950 px-1 text-xs text-slate-300">
        {[...new Set([0.25, 0.5, 1, 2, 4, 8, state.speed])].sort((a, b) => a - b).map(speed => <option key={speed} value={speed}>{speed}×</option>)}
      </select>
      {live && <button type="button" disabled={!available} aria-pressed={state.followLive} onClick={() => playback.follow()}
        className={`inline-flex h-7 items-center gap-1 rounded px-2 text-xs disabled:opacity-35 ${state.followLive ? 'bg-emerald-500/15 text-emerald-400' : 'text-slate-400 hover:bg-slate-800'}`}>
        <Radio size={13} />Live
      </button>}
    </div>}
    <div className="flex min-h-4 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-2xs text-slate-500">
      <span className="font-mono tabular-nums">{linked ? 'Linked' : range ? `${(time - range.min).toFixed(2)} / ${(range.max - range.min).toFixed(2)} s` : 'No timeline'}
        {(range || linked) && <span className="ml-3">t = {time.toFixed(3)} s</span>}
        <span aria-label="Grid spacing" className="ml-3">Grid: 1 m</span>
        <span aria-label="Displayed coordinates" className="ml-3">World: ENU · Body: FLU</span>
      </span>
      {!disabled && missing.length > 0 ? <span role="status" className="text-amber-500">{missing.join(' + ')} unavailable at this time{modelPreview.length > 0 ? ` · ${modelPreview.join(' · ')}` : ''}</span>
        : <span>{config.position ? `${data?.position?.length.toLocaleString() ?? 0} position frames` : ''}
          {config.position && config.attitude ? ' · ' : ''}{config.attitude ? `${data?.attitude?.length.toLocaleString() ?? 0} attitude frames` : ''}</span>}
    </div>
  </div>;
}
