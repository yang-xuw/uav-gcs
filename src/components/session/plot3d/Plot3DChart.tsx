import { Box, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlotChartPanelProps } from '../PlotChartPanel';
import type { PlotChartConfig } from '../../../models/plot';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';
import AnchoredPopover from '../../ui/AnchoredPopover';
import { useChartResize } from '../plot/useChartResize';
import { attitudeKeys, defaultSpatialConfig, positionKeys } from './config';
import Plot3DSettings from './Plot3DSettings';
import SpatialTimeline from './SpatialTimeline';
import { SpatialScene } from './SpatialScene';
import { SpatialPlayback } from './SpatialPlayback';
import { useSpatialData } from './useSpatialData';
import { useSessionAnalysis } from '../analysis/useSessionAnalysis';

const actionClass = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500';

export default function Plot3DChart(props: PlotChartPanelProps) {
  const { config, messageOptions, timelineMode, onRemove } = props;
  const live = timelineMode === 'runtime-relative';
  const spatial = useMemo(() => config.spatial ?? defaultSpatialConfig(live), [config.spatial, live]);
  const height = Math.max(320, config.height);
  const latest = useRef({ props, spatial });
  useLayoutEffect(() => { latest.current = { props, spatial }; });
  const [localPlayback] = useState(() => new SpatialPlayback());
  const { analysis, linked } = useSessionAnalysis(props.sessionId);
  const playback = linked ? analysis.playback : localPlayback;
  const playbackRef = useRef(playback);
  const wasLinked = useRef(linked);
  useLayoutEffect(() => { playbackRef.current = playback; }, [playback]);
  const commit = useCallback((chartPatch: Partial<PlotChartConfig>, spatialPatch: Partial<SpatialPlotConfig> = {}) => {
    const current = latest.current;
    const { timeSeconds, speed, followLive } = playbackRef.current.getSnapshot();
    const spatial = { ...current.spatial, timeSeconds, speed, followLive, ...spatialPatch };
    const config = { ...current.props.config, ...chartPatch, spatial };
    // Camera and playback events can arrive before React commits the previous update.
    latest.current = { spatial, props: { ...current.props, config } };
    current.props.onConfigChange(config);
  }, []);
  const scene = useRef<SpatialScene | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const settingsId = useId();
  const source = useSpatialData({ ...props, config: spatial, generation: props.generation ?? 0, sourceReady: props.sourceReady ?? true });
  const sourceKey = JSON.stringify([props.sessionId, props.generation, props.clearEpoch, props.sessionStartedAtMs,
    timelineMode, positionKeys(spatial.position), attitudeKeys(spatial.attitude), spatial.attitude?.kind]);

  useEffect(() => {
    try {
      scene.current = new SpatialScene(canvas.current!, {
        error: setRendererError,
        camera: camera => commit({}, { camera }),
      });
    } catch (error) {
      // Renderer initialization is an external capability check (WebGL may be unavailable).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRendererError(String(error));
    }
    const pauseHidden = () => { if (document.hidden) playbackRef.current.pause(); };
    document.addEventListener('visibilitychange', pauseHidden);
    return () => {
      commit({}); localPlayback.dispose();
      scene.current?.dispose(); scene.current = null;
      document.removeEventListener('visibilitychange', pauseHidden);
    };
  }, [localPlayback, commit]);

  useEffect(() => {
    localPlayback.setCallbacks(() => {}, () => commit({}));
    if (linked) localPlayback.pause();
    const render = () => {
      const time = playback.getSnapshot().timeSeconds;
      if (time !== null) scene.current?.setTime(time, latest.current.props.timelineMode === 'runtime-relative');
    };
    const unsubscribe = playback.subscribe(render);
    render();
    return unsubscribe;
  }, [linked, localPlayback, playback, commit]);

  useEffect(() => {
    scene.current?.setData(spatial, source.data);
    if (!linked) {
      localPlayback.sync(sourceKey, source.data?.range ?? null, spatial, live);
      if (wasLinked.current) {
        const shared = analysis.playback.getSnapshot();
        if (shared.timeSeconds !== null) localPlayback.seek(shared.timeSeconds);
        if (shared.followLive) localPlayback.follow();
        else localPlayback.commit();
      }
    }
    else {
      const time = playback.getSnapshot().timeSeconds;
      if (time !== null) scene.current?.setTime(time, live);
    }
    wasLinked.current = linked;
  }, [spatial, source.data, sourceKey, playback, localPlayback, linked, live, analysis]);

  useEffect(() => {
    if (!settingsOpen) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (!settingsButton.current?.contains(target) && !popover.current?.contains(target)) setSettingsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); setSettingsOpen(false); settingsButton.current?.focus();
    };
    popover.current?.querySelector<HTMLElement>('select, button')?.focus();
    window.addEventListener('pointerdown', outside); window.addEventListener('focusin', outside); window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside); window.removeEventListener('focusin', outside); window.removeEventListener('keydown', escape);
    };
  }, [settingsOpen]);

  const resize = useChartResize(wrapper, scene, height, height => commit({ height }), 320);
  const changeSettings = (next: SpatialPlotConfig) => {
    const bindingKey = (value: SpatialPlotConfig) => JSON.stringify([positionKeys(value.position), attitudeKeys(value.attitude), value.attitude?.kind]);
    const { timeSeconds, speed, followLive } = playback.getSnapshot();
    commit({}, { ...next, speed, followLive, timeSeconds: bindingKey(next) === bindingKey(spatial) ? timeSeconds : null });
  };
  const error = source.error ?? rendererError;
  const incomplete = [spatial.position && positionKeys(spatial.position).some(key => !key) ? 'X / Y / Z' : '',
    spatial.attitude && attitudeKeys(spatial.attitude).some(key => !key) ? (spatial.attitude.kind === 'euler' ? 'Roll / Pitch / Yaw' : 'W / X / Y / Z') : ''].filter(Boolean);
  const emptyMessage = incomplete.length ? `Select ${incomplete.join(' and ')} fields in Chart settings.`
    : source.configured ? 'No matching frames yet. Components must belong to the same message timestamp.'
      : 'Choose a position reference, an attitude reference, or both.';
  const name = (messageName: string) => messageOptions.find(message => message.messageName === messageName)?.displayName ?? messageName;

  return <div data-plot-chart-id={config.id} tabIndex={-1} className="border-b border-slate-800 outline-none">
    <div className="flex min-h-10 items-center gap-2 border-b border-slate-800 bg-slate-900 px-2 py-1.5 text-xs">
      <span className="flex shrink-0 items-center gap-1.5 font-medium text-slate-200"><Box size={15} />{config.title || '3D'}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 text-slate-400">
        {spatial.position && <span className="truncate" title={name(spatial.position.messageName)}>Position: <span className="text-slate-200">{name(spatial.position.messageName)}</span></span>}
        {spatial.attitude && <span className="truncate" title={name(spatial.attitude.messageName)}>Attitude: <span className="text-slate-200">{name(spatial.attitude.messageName)}</span></span>}
      </div>
      <button type="button" className={actionClass} aria-label="Reset 3D view" title="Reset view" onClick={() => scene.current?.resetView()}><RotateCcw size={15} /></button>
      <button ref={settingsButton} type="button" className={`${actionClass} ${settingsOpen ? 'bg-slate-800 text-slate-100' : ''}`}
        aria-label="Chart settings" aria-expanded={settingsOpen} aria-controls={settingsId} aria-haspopup="dialog" title="Chart settings"
        onClick={() => setSettingsOpen(value => !value)}><Settings2 size={15} /></button>
      <button type="button" className={`${actionClass} hover:text-red-400`} aria-label="Remove chart" title="Remove chart" onClick={onRemove}><Trash2 size={15} /></button>
    </div>
    <AnchoredPopover open={settingsOpen} anchorRef={settingsButton} ref={popover}
      width={380} maxHeight={580} className="rounded-lg border border-slate-700 bg-slate-950 shadow-xl shadow-black/30">
      <div id={settingsId} role="dialog" aria-label="Chart settings">
        <Plot3DSettings config={spatial} messages={messageOptions} onChange={changeSettings}
          onDimensionChange={dimension => commit({ dimension })} />
      </div>
    </AnchoredPopover>
    <div ref={wrapper} className="relative overflow-hidden bg-slate-950" style={{ height }}>
      <canvas ref={canvas} className="block h-full w-full touch-none" aria-label="3D trajectory and attitude" />
      {(error || !source.data?.range) && <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80 px-6 text-center">
        <div className="max-w-lg space-y-3 text-sm text-slate-400">
          {error ? <p role="alert" className="text-red-400">{error}</p>

              : <><p>{props.sourceReady === false ? 'Waiting for the log to finish loading…' : emptyMessage}</p><button type="button" className="text-emerald-400 hover:underline" onClick={() => setSettingsOpen(true)}>Configure 3D references</button></>}
        </div>
      </div>}
      <div onMouseDown={resize} title="Resize chart" className="absolute bottom-0 left-0 right-0 z-10 h-1 cursor-row-resize hover:bg-emerald-500/40" />
    </div>
    {incomplete.length > 0 && source.data?.range && <p className="bg-slate-900 px-3 py-1 text-2xs text-amber-500">{emptyMessage}</p>}
    <SpatialTimeline playback={playback} data={source.data} config={spatial} live={live} linked={linked} disabled={Boolean(error) || props.sourceReady === false} />
  </div>;
}
